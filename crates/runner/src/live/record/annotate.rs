//! What automation adds to a recording for its edit: captions, zooms, the pointer drawing
//! attention to a place, and marks, by which stretches are played faster or left out.

use std::{f64::consts::TAU, time::Duration};

use anyhow::{Context, bail, ensure};
use aperture_compositor::Input;
use async_trait::async_trait;
use serde::Serialize;
use serde_json::json;
use tokio::time::sleep;
use tracing::warn;

use super::{Entry, OpenFocus, Recordings, State};
use crate::cdp;

const CAPTION_MAX_CHARS: usize = 200;
const CAPTION_MS: (u64, u64, u64) = (3000, 200, 30_000);
const FOCUS_MAX_ZOOM: f64 = 4.0;
const FOCUS_MS: (u64, u64) = (200, 10_000);
/// A focus nobody reset zooms out after this.
const FOCUS_OPEN_FOR: Duration = Duration::from_secs(60);
/// How often an element a focus follows is looked at.
const FOCUS_TRACK_EVERY: Duration = Duration::from_millis(100);
const ATTENTION_MS: (u64, u64, u64) = (1200, 300, 5000);
const ATTENTION_RADIUS: (f64, f64, f64) = (40.0, 8.0, 300.0);
const ATTENTION_LOOPS: (u64, u64, u64) = (2, 1, 5);
const ATTENTION_STEP: Duration = Duration::from_micros(16_667);
const MARK_MAX_CHARS: usize = 100;
const SPEED: (f64, f64) = (1.0, 32.0);

#[derive(Debug, Clone, Copy, Serialize, serde::Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
}

/// What a focus zooms on.
pub enum Subject {
    /// A fixed area of the page's viewport.
    Rect(Rect),
    /// An element, which the zoom follows as the page moves.
    Selector(String),
    /// The pointer, which the zoom follows as automation moves it.
    Pointer,
}

/// Where attention is drawn to.
pub enum Place {
    Point { x: f64, y: f64 },
    Selector(String),
}

/// The pointer an annotation moves, in the recorded target's CSS px.
#[async_trait]
pub trait Pointer: Send + Sync {
    /// Goes to `x`,`y` along a way the eye can follow, where the session's pace has one.
    async fn travel(&self, x: f64, y: f64) -> anyhow::Result<()>;
    /// Is at `x`,`y` at once.
    async fn step(&self, x: f64, y: f64) -> anyhow::Result<()>;
}

/// The compositor's pointer in the target's window, for whoever has no automation's to
/// move: it goes everywhere at once.
struct Compositor<'a> {
    recordings: &'a Recordings,
    target: &'a str,
}

#[async_trait]
impl Pointer for Compositor<'_> {
    async fn travel(&self, x: f64, y: f64) -> anyhow::Result<()> {
        self.step(x, y).await
    }

    async fn step(&self, x: f64, y: f64) -> anyhow::Result<()> {
        let (window, zoom) = {
            let targets = self.recordings.0.targets.borrow();
            let shown = targets.iter().find(|shown| shown.id == self.target);
            shown
                .map(|shown| (shown.window, shown.zoom))
                .context("the recorded target is gone")?
        };
        self.recordings.0.compositor.input(Input::PointerMotion {
            window,
            x: x * zoom,
            y: y * zoom,
        });
        Ok(())
    }
}

/// What an annotation is given, whichever it is.
#[derive(serde::Deserialize, Default)]
pub struct Annotation {
    /// The recording, where more than one runs.
    pub id: Option<String>,
    pub duration_ms: Option<u64>,
    pub text: Option<String>,
    pub rect: Option<Rect>,
    pub selector: Option<String>,
    pub pointer: Option<bool>,
    pub zoom: Option<f64>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub radius: Option<f64>,
    pub loops: Option<u64>,
    pub name: Option<String>,
    pub speed: Option<f64>,
    pub from: Option<String>,
    pub to: Option<String>,
}

impl Recordings {
    /// Adds an annotation to a running recording. Focus on an element and attention use
    /// the automation's pointer where one is given.
    pub async fn annotate(
        &self,
        kind: &str,
        asked: Annotation,
        pointer: Option<&dyn Pointer>,
    ) -> anyhow::Result<&'static str> {
        let id = asked.id.as_deref();
        match kind {
            "caption" => {
                let text = asked.text.context("pass the caption's `text`")?;
                self.caption(id, &text, asked.duration_ms)?;
                Ok("captioned")
            }
            "focus" => {
                let follows_pointer = asked.pointer.unwrap_or(false);
                let subject = match (asked.rect, asked.selector, follows_pointer) {
                    (Some(rect), None, false) => Subject::Rect(rect),
                    (None, Some(selector), false) => Subject::Selector(selector),
                    (None, None, true) => Subject::Pointer,
                    _ => bail!("pass exactly one of `rect`, `selector` and `pointer`"),
                };
                let zoom = asked.zoom.context("pass the `zoom` factor")?;
                self.focus(id, subject, zoom, asked.duration_ms, pointer)
                    .await?;
                Ok("focused")
            }
            "reset_focus" => {
                self.reset_focus(id)?;
                Ok("zoomed out")
            }
            "attention" => {
                let place = match (asked.x.zip(asked.y), asked.selector) {
                    (Some((x, y)), None) => Place::Point { x, y },
                    (None, Some(selector)) => Place::Selector(selector),
                    _ => bail!("pass `x` and `y`, or a `selector`, not both"),
                };
                let (radius, loops, duration_ms) = (asked.radius, asked.loops, asked.duration_ms);
                self.attention(id, place, radius, loops, duration_ms, pointer)
                    .await?;
                Ok("done")
            }
            "mark" => {
                let name = asked.name.context("pass the mark's `name`")?;
                self.mark(id, &name)?;
                Ok("marked")
            }
            "speed" => {
                let speed = asked.speed.context("pass the `speed`, 1 for as it was")?;
                self.speed(id, speed, asked.from.as_deref(), asked.to.as_deref())
            }
            "discard" => {
                let from = asked.from.context("pass the mark to discard `from`")?;
                self.discard(id, &from, asked.to.as_deref())?;
                Ok("discarded")
            }
            other => bail!(
                "{other:?} is none of caption, focus, reset_focus, attention, mark, speed and \
                 discard"
            ),
        }
    }

    /// Shows a text in a recording's edit from now on, for `duration_ms`.
    pub fn caption(
        &self,
        id: Option<&str>,
        text: &str,
        duration_ms: Option<u64>,
    ) -> anyhow::Result<()> {
        let text = text.trim();
        let length = text.chars().count();
        ensure!(
            (1..=CAPTION_MAX_CHARS).contains(&length),
            "text must be 1 to {CAPTION_MAX_CHARS} characters"
        );
        let duration_ms = bounded(duration_ms, CAPTION_MS)?;
        let (id, _) = self.pick(id)?;
        let now = self.now();
        let recordings = self.0.recordings.lock().expect("not poisoned");
        let entry = recordings.get(&id).context("no such recording")?;
        let fields = json!({ "text": text, "duration_ms": duration_ms });
        entry.journal.add("caption", now, now, fields);
        Ok(())
    }

    /// Zooms a recording's edit on `subject`, until it is reset, replaced by another focus,
    /// the recording stops or a minute passes; or for `duration_ms`, which this then waits
    /// for.
    pub async fn focus(
        &self,
        id: Option<&str>,
        subject: Subject,
        zoom: f64,
        duration_ms: Option<u64>,
        pointer: Option<&dyn Pointer>,
    ) -> anyhow::Result<()> {
        ensure!(
            zoom > 1.0 && zoom <= FOCUS_MAX_ZOOM,
            "zoom must be above 1 and at most {FOCUS_MAX_ZOOM}"
        );
        if let Some(duration) = duration_ms {
            ensure!(
                (FOCUS_MS.0..=FOCUS_MS.1).contains(&duration),
                "duration_ms must be {} to {}",
                FOCUS_MS.0,
                FOCUS_MS.1
            );
        }
        let (id, target) = self.pick(id)?;
        let (rect, follow, selector) = match subject {
            Subject::Rect(rect) => (rect, None, None),
            Subject::Selector(selector) => {
                let rect = self
                    .measure(&target, &selector, pointer.is_some())
                    .await?
                    .context("the selector matched no element")?;
                if let Some(pointer) = pointer {
                    pointer
                        .travel(rect.x + rect.width / 2.0, rect.y + rect.height / 2.0)
                        .await?;
                }
                (rect, Some("element"), Some(selector))
            }
            Subject::Pointer => (
                Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 0.0,
                    height: 0.0,
                },
                Some("pointer"),
                None,
            ),
        };

        let serial = {
            let mut recordings = self.0.recordings.lock().expect("not poisoned");
            let entry = recordings.get_mut(&id).context("no such recording")?;
            ensure!(
                entry.recording.state == State::Recording,
                "the recording stopped"
            );
            ensure!(
                entry.recording.target == target,
                "the recording changed tabs"
            );
            self.close_focus(entry, None, "replaced");
            entry.focuses += 1;
            // The pointer is where automation last put it; before it moved, in the middle.
            let rect = match (follow, entry.pointer) {
                (Some("pointer"), Some((x, y))) => Rect { x, y, ..rect },
                (Some("pointer"), None) => self.middle(&target).unwrap_or(rect),
                _ => rect,
            };
            entry.focus = Some(OpenFocus {
                serial: entry.focuses,
                started: self.now(),
                rect,
                zoom,
                follow,
                track: Vec::new(),
            });
            entry.focuses
        };

        if let Some(selector) = selector {
            tokio::spawn(self.clone().track(id.clone(), serial, target, selector));
        }
        match duration_ms {
            Some(duration) => {
                sleep(Duration::from_millis(duration)).await;
                self.end_focus(&id, Some(serial), "duration");
            }
            None => {
                let recordings = self.clone();
                tokio::spawn(async move {
                    sleep(FOCUS_OPEN_FOR).await;
                    recordings.end_focus(&id, Some(serial), "expired");
                });
            }
        }
        Ok(())
    }

    /// Zooms a recording's edit out of its focus.
    pub fn reset_focus(&self, id: Option<&str>) -> anyhow::Result<()> {
        let (id, _) = self.pick(id)?;
        self.end_focus(&id, None, "reset");
        Ok(())
    }

    /// Circles the pointer around a place, so that whoever watches the recording looks
    /// there: `pointer` travels to the circle and stays where it ends, or the
    /// compositor's goes there at once. It waits until the pointer is done.
    pub async fn attention(
        &self,
        id: Option<&str>,
        place: Place,
        radius: Option<f64>,
        loops: Option<u64>,
        duration_ms: Option<u64>,
        pointer: Option<&dyn Pointer>,
    ) -> anyhow::Result<()> {
        let radius = radius.unwrap_or(ATTENTION_RADIUS.0);
        ensure!(
            (ATTENTION_RADIUS.1..=ATTENTION_RADIUS.2).contains(&radius),
            "radius must be {} to {}",
            ATTENTION_RADIUS.1,
            ATTENTION_RADIUS.2
        );
        let loops = bounded(loops, ATTENTION_LOOPS).map_err(|_| {
            anyhow::anyhow!(
                "loops must be {} to {}",
                ATTENTION_LOOPS.1,
                ATTENTION_LOOPS.2
            )
        })?;
        let duration = Duration::from_millis(bounded(duration_ms, ATTENTION_MS)?);
        let (id, target) = self.pick(id)?;
        let (x, y) = match place {
            Place::Point { x, y } => (x, y),
            Place::Selector(selector) => {
                let rect = self
                    .measure(&target, &selector, false)
                    .await?
                    .context("the selector matched no element")?;
                (rect.x + rect.width / 2.0, rect.y + rect.height / 2.0)
            }
        };
        let compositor = Compositor {
            recordings: self,
            target: &target,
        };
        let pointer = pointer.unwrap_or(&compositor);

        let started = self.now();
        // The circle starts where its angle is naught.
        pointer.travel(x + radius, y).await?;
        // A frame of the display at a time, each where the circle is by then: steps that
        // waited for the one before would come as late as it was, and the circle stutter.
        let begun = tokio::time::Instant::now();
        let mut frames = tokio::time::interval(ATTENTION_STEP);
        frames.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            frames.tick().await;
            let turned = (begun.elapsed().as_secs_f64() / duration.as_secs_f64()).min(1.0);
            // Eased in and out, as a hand starts and stops.
            let eased = turned * turned * (3.0 - 2.0 * turned);
            let angle = TAU * loops as f64 * eased;
            pointer
                .step(x + radius * angle.cos(), y + radius * angle.sin())
                .await?;
            if turned >= 1.0 {
                break;
            }
        }
        let fields = json!({ "x": x, "y": y, "radius": radius, "loops": loops });
        let recordings = self.0.recordings.lock().expect("not poisoned");
        if let Some(entry) = recordings.get(&id) {
            entry.journal.add("attention", started, self.now(), fields);
        }
        Ok(())
    }

    /// Names this point of a recording, for a later `speed` or `discard` to begin or end at.
    /// A name that was set before is moved here.
    pub fn mark(&self, id: Option<&str>, name: &str) -> anyhow::Result<()> {
        let name = name.trim();
        let length = name.chars().count();
        ensure!(
            (1..=MARK_MAX_CHARS).contains(&length),
            "name must be 1 to {MARK_MAX_CHARS} characters"
        );
        let (id, _) = self.pick(id)?;
        let now = self.now();
        let mut recordings = self.0.recordings.lock().expect("not poisoned");
        let entry = recordings.get_mut(&id).context("no such recording")?;
        entry.marks.insert(name.to_owned(), now);
        entry.journal.add("mark", now, now, json!({ "name": name }));
        Ok(())
    }

    /// Plays a stretch of a recording's edit `speed` times faster: between the marks `from`
    /// and `to`, or from `from` until now; without `from`, from now until it is asked again,
    /// with 1 to play on as it was.
    pub fn speed(
        &self,
        id: Option<&str>,
        speed: f64,
        from: Option<&str>,
        to: Option<&str>,
    ) -> anyhow::Result<&'static str> {
        ensure!(
            (SPEED.0..=SPEED.1).contains(&speed),
            "speed must be {} to {}",
            SPEED.0,
            SPEED.1
        );
        let (id, _) = self.pick(id)?;
        let now = self.now();
        let mut recordings = self.0.recordings.lock().expect("not poisoned");
        let entry = recordings.get_mut(&id).context("no such recording")?;
        if from.is_none() {
            ensure!(to.is_none(), "`to` takes a `from`");
            self.close_speed(entry);
            if speed == 1.0 {
                return Ok("playing as it was");
            }
            entry.speeding = Some((now, speed));
            return Ok("speeding up until asked again");
        }
        let (started, ended) = between(entry, from, to, now)?;
        let fields = json!({ "speed": speed, "from": from, "to": to });
        entry.journal.add("speed", started, ended, fields);
        Ok("sped up")
    }

    /// Leaves a stretch of a recording out of its edit: between the marks `from` and `to`,
    /// or from `from` until now.
    pub fn discard(&self, id: Option<&str>, from: &str, to: Option<&str>) -> anyhow::Result<()> {
        let (id, _) = self.pick(id)?;
        let now = self.now();
        let mut recordings = self.0.recordings.lock().expect("not poisoned");
        let entry = recordings.get_mut(&id).context("no such recording")?;
        let (started, ended) = between(entry, Some(from), to, now)?;
        let fields = json!({ "from": from, "to": to });
        entry.journal.add("discard", started, ended, fields);
        Ok(())
    }

    /// Ends the speed asked for until another is, and journals it.
    pub(super) fn close_speed(&self, entry: &mut Entry) {
        if let Some((started, speed)) = entry.speeding.take() {
            let fields = json!({ "speed": speed, "from": null, "to": null });
            entry.journal.add("speed", started, self.now(), fields);
        }
    }

    /// The target the running recording an annotation is for records.
    pub fn annotated(&self, id: Option<&str>) -> anyhow::Result<String> {
        Ok(self.pick(id)?.1)
    }

    /// The recording an annotation is for: the one named, or the only one that runs. Also
    /// the target it records.
    fn pick(&self, id: Option<&str>) -> anyhow::Result<(String, String)> {
        let recordings = self.0.recordings.lock().expect("not poisoned");
        let mut running = recordings
            .values()
            .map(|entry| &entry.recording)
            .filter(|recording| recording.state == State::Recording)
            .filter(|recording| id.is_none_or(|id| recording.id == id));
        match (running.next(), running.next()) {
            (Some(recording), None) => Ok((recording.id.clone(), recording.target.clone())),
            (None, _) => bail!("no such recording is running"),
            (Some(_), Some(_)) => {
                bail!("several recordings are running: pass the recording's `id`")
            }
        }
    }

    fn end_focus(&self, id: &str, serial: Option<u64>, reason: &str) {
        let mut recordings = self.0.recordings.lock().expect("not poisoned");
        if let Some(entry) = recordings.get_mut(id) {
            self.close_focus(entry, serial, reason);
        }
    }

    /// Ends the recording's focus and journals it; with `serial`, only when it is still
    /// that one.
    pub(super) fn close_focus(&self, entry: &mut Entry, serial: Option<u64>, reason: &str) {
        if serial
            .is_some_and(|serial| entry.focus.as_ref().map(|focus| focus.serial) != Some(serial))
        {
            return;
        }
        let Some(focus) = entry.focus.take() else {
            return;
        };
        let fields = json!({
            "rect": focus.rect,
            "zoom": focus.zoom,
            "follow": focus.follow,
            "track": focus.track,
            "ended": reason,
        });
        entry
            .journal
            .add("focus", focus.started, self.now(), fields);
    }

    /// Follows the element a focus is on for as long as the focus lasts, noting where it
    /// moved to.
    async fn track(self, id: String, serial: u64, target: String, selector: String) {
        let probe = match Probe::attach(&self.0.browser, &target).await {
            Ok(probe) => probe,
            Err(err) => {
                warn!(recording = %id, "a focus does not follow its element: {err:#}");
                return;
            }
        };
        let mut last = None;
        loop {
            sleep(FOCUS_TRACK_EVERY).await;
            // The page may be navigating: a look that fails is no end of the focus.
            let rect = probe.rect(&selector, false).await.ok().flatten();
            let mut recordings = self.0.recordings.lock().expect("not poisoned");
            let focus = recordings
                .get_mut(&id)
                .and_then(|entry| entry.focus.as_mut())
                .filter(|focus| focus.serial == serial);
            let Some(focus) = focus else {
                break;
            };
            if let Some(rect) = rect {
                let moved = (rect.x, rect.y, rect.width, rect.height);
                if last.replace(moved) != Some(moved) {
                    let at_ms = self.now().saturating_sub(focus.started).as_millis() as u64;
                    focus.track.push(json!({ "at_ms": at_ms, "rect": rect }));
                }
            }
        }
        probe.detach().await;
    }

    /// Where an element is in the target's viewport; none when there is no such element.
    async fn measure(
        &self,
        target: &str,
        selector: &str,
        scroll: bool,
    ) -> anyhow::Result<Option<Rect>> {
        let probe = Probe::attach(&self.0.browser, target).await?;
        let rect = probe.rect(selector, scroll).await;
        probe.detach().await;
        rect
    }

    /// The middle of the target's viewport, as a rectangle without a size.
    fn middle(&self, target: &str) -> Option<Rect> {
        let targets = self.0.targets.borrow();
        let shown = targets.iter().find(|shown| shown.id == target)?;
        Some(Rect {
            x: f64::from(shown.width) / 2.0,
            y: f64::from(shown.height) / 2.0,
            width: 0.0,
            height: 0.0,
        })
    }
}

/// The stretch between two marks of a recording, or from one until now.
fn between(
    entry: &Entry,
    from: Option<&str>,
    to: Option<&str>,
    now: Duration,
) -> anyhow::Result<(Duration, Duration)> {
    let mark = |name: &str| {
        let at = entry.marks.get(name.trim()).copied();
        at.with_context(|| format!("the recording has no mark {name:?}"))
    };
    let started = match from {
        Some(from) => mark(from)?,
        None => now,
    };
    let ended = match to {
        Some(to) => mark(to)?,
        None => now,
    };
    ensure!(started <= ended, "the mark `to` is before the mark `from`");
    Ok((started, ended))
}

/// A value an annotation gives or leaves to its default, within its bounds.
fn bounded(value: Option<u64>, (default, low, high): (u64, u64, u64)) -> anyhow::Result<u64> {
    let value = value.unwrap_or(default);
    ensure!(
        (low..=high).contains(&value),
        "duration_ms must be {low} to {high}"
    );
    Ok(value)
}

/// A DevTools session on a target, for looking at where its elements are.
struct Probe<'a> {
    browser: &'a cdp::Client,
    session: String,
}

impl<'a> Probe<'a> {
    async fn attach(browser: &'a Option<cdp::Client>, target: &str) -> anyhow::Result<Self> {
        let browser = browser
            .as_ref()
            .context("tracking an element requires Chromium")?;
        let attached = browser
            .call(
                "Target.attachToTarget",
                json!({ "targetId": target, "flatten": true }),
            )
            .await?;
        let session = attached["sessionId"]
            .as_str()
            .context("the browser attached no session")?
            .to_owned();
        Ok(Self { browser, session })
    }

    async fn rect(&self, selector: &str, scroll: bool) -> anyhow::Result<Option<Rect>> {
        let selector = serde_json::to_string(selector)?;
        let expression = format!(
            "(() => {{ const e = document.querySelector({selector}); if (!e) return null; \
             if ({scroll}) e.scrollIntoView({{ block: 'nearest', inline: 'nearest', behavior: 'instant' }}); \
             const r = e.getBoundingClientRect(); \
             return {{ x: r.x, y: r.y, width: r.width, height: r.height }}; }})()"
        );
        let evaluated = self
            .browser
            .call_in(
                Some(&self.session),
                "Runtime.evaluate",
                json!({ "expression": expression, "returnByValue": true }),
            )
            .await?;
        ensure!(
            evaluated.get("exceptionDetails").is_none(),
            "the selector is not valid"
        );
        let rect = evaluated["result"]["value"].clone();
        serde_json::from_value(rect).context("the element's place is not read")
    }

    async fn detach(self) {
        let detach = json!({ "sessionId": self.session });
        // A target that closed took the session with it.
        let _ = self.browser.call("Target.detachFromTarget", detach).await;
    }
}
