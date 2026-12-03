//! A tab as `browse` drives it: its DevTools session, with pointer and key input going to
//! the compositor instead, where those who watch see it.

use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::Context;
use aperture_compositor::{Button, Input, WindowId};
use async_trait::async_trait;
use browse_core::{Cdp, CdpError, CdpEvent};
use serde_json::{Value, json};
use tokio::{
    sync::{broadcast, watch},
    time::{Instant, sleep, sleep_until, timeout},
};

use browse_page::input::char_definition;

use super::keys::evdev_code;
use crate::{
    cdp,
    live::record::Recordings,
    pace::{Pace, Paced},
    presence::{Mark, MemberId, Presence, Shown},
    targets::Target,
};

/// How long the automation waits for a tab a person drives before it gives up on it.
const TAB_FREE_WITHIN: Duration = Duration::from_secs(15);
/// How long the page gets to take in input the compositor delivered, before the command
/// that caused it counts as done.
const INPUT_SETTLES_WITHIN: Duration = Duration::from_millis(500);
/// How long a key typed out is held down at most: no longer than half the wait for the next.
const KEY_HELD: Duration = Duration::from_millis(35);
/// Commands of the tab's own, beside DevTools': `text` typed out on the window's keyboard
/// at the session's pace, and the pointer put at `x`,`y` at once.
pub(super) const TYPE_KEYS: &str = "Aperture.typeKeys";
pub(super) const POINT_AT: &str = "Aperture.pointAt";
/// About how far apart `browse` sends the samples of the pointer's travel.
const TRAVEL_STEP: Duration = Duration::from_micros(12_500);
/// Input that came this soon after the input before it is of one gesture with it, and
/// goes as far after it as it came.
const GESTURE_GAP: Duration = Duration::from_secs(1);
/// How long a picture of the page may take. The browser answers once the page draws, and
/// a page whose window shows another draws nothing: without a bound, the caller would
/// wait for as long as its own patience lasts and learn nothing.
const DRAWN_WITHIN: Duration = Duration::from_secs(30);

/// Where the tab's input stands: it goes one at a time, in the order it came.
#[derive(Default)]
struct Turn {
    /// When the last input came, and when it went.
    last: Option<(Instant, Instant)>,
    /// When input was last refused for a tab someone else held all the while: what came
    /// before then is refused with it, rather than wait as long again.
    refused: Option<Instant>,
}

/// A tab's DevTools session, attached through the browser's connection.
pub(super) struct TabSession {
    browser: cdp::Client,
    targets: watch::Receiver<Vec<Target>>,
    recordings: Recordings,
    pace: Paced,
    target: String,
    session: String,
    presence: Arc<Presence>,
    /// The member the automation acts as in the tab during a mutating call.
    actor: Mutex<Option<MemberId>>,
    /// Serializes callers whose tool calls may act in this tab so one finishes before
    /// another changes who acts in it.
    acting: Arc<tokio::sync::Mutex<()>>,
    /// Input to the tab waits here for the input before it. A gesture is sent a sample at
    /// a time without waiting for each to arrive, so samples that wait for the tab to be
    /// free would otherwise go once it is in whatever order they wake in, and a press
    /// amid the travel before it.
    turn: tokio::sync::Mutex<Turn>,
    /// Where the tab's events go; none once the session ended, which closes the streams of
    /// those who listen.
    events: Mutex<Option<broadcast::Sender<CdpEvent>>>,
}

impl TabSession {
    pub async fn attach(
        browser: cdp::Client,
        targets: watch::Receiver<Vec<Target>>,
        recordings: Recordings,
        pace: Paced,
        target: String,
        presence: Arc<Presence>,
    ) -> anyhow::Result<Arc<Self>> {
        // Before attaching, so no event of the session is missed.
        let mut browser_events = browser.events();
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
        let (events, _) = broadcast::channel(1024);
        let attached = Arc::new(Self {
            browser,
            targets,
            recordings,
            pace,
            target,
            session,
            presence,
            actor: Mutex::new(None),
            acting: Arc::default(),
            turn: tokio::sync::Mutex::default(),
            events: Mutex::new(Some(events.clone())),
        });

        // Events of the tab's session are the tab's own; those of the sessions attached
        // below it, such as out-of-process frames, are passed on under their session id.
        let tab = Arc::downgrade(&attached);
        let own = attached.session.clone();
        tokio::spawn(async move {
            let mut children: HashSet<String> = HashSet::new();
            while let Some(event) = browser_events.next().await {
                let about = event.params["sessionId"].as_str();
                let session_id = match &event.session {
                    Some(session) if *session == own => None,
                    Some(session) if children.contains(session) => Some(session.clone()),
                    // The browser says the tab's session ended.
                    None if event.method == "Target.detachedFromTarget" && about == Some(&own) => {
                        break;
                    }
                    _ => continue,
                };
                match (event.method.as_str(), about) {
                    ("Target.attachedToTarget", Some(child)) => {
                        children.insert(child.to_owned());
                    }
                    ("Target.detachedFromTarget", Some(child)) => {
                        children.remove(child);
                    }
                    _ => {}
                }
                let _ = events.send(CdpEvent {
                    method: event.method,
                    params: event.params,
                    session_id,
                });
            }
            if let Some(tab) = tab.upgrade() {
                tab.events.lock().expect("not poisoned").take();
            }
        });
        Ok(attached)
    }

    pub fn is_attached(&self) -> bool {
        self.events.lock().expect("not poisoned").is_some()
    }

    /// Serializes callers whose tool calls may send input to this tab so one finishes
    /// before another sets who acts in it.
    pub fn acting(&self) -> &Arc<tokio::sync::Mutex<()>> {
        &self.acting
    }

    /// What the automation does in the tab during this call is this member's.
    pub fn acts_as(&self, actor: MemberId) {
        *self.actor.lock().expect("not poisoned") = Some(actor);
    }

    fn actor(&self) -> Option<MemberId> {
        *self.actor.lock().expect("not poisoned")
    }

    /// The tab's number.
    fn tab(&self) -> Option<u32> {
        self.targets
            .borrow()
            .iter()
            .find(|target| target.id == self.target)
            .map(|target| target.tab)
    }

    /// The window that shows the tab now.
    fn window(&self) -> Option<WindowId> {
        self.targets
            .borrow()
            .iter()
            .find(|target| target.id == self.target)
            .map(|target| target.window)
    }

    /// Inserts text a character at a time as the session's pace allows.
    async fn type_out(&self, text: &str, pace: Pace) -> Result<bool, CdpError> {
        let Some(gaps) = pace.keystrokes(text).filter(|gaps| gaps.len() >= 2) else {
            return Ok(false);
        };
        let mut due = Instant::now();
        for (typed, gap) in text.chars().zip(gaps) {
            sleep_until(due).await;
            self.insert(typed).await?;
            due += gap;
        }
        Ok(true)
    }

    /// Inserts a character as the page's input method would.
    async fn insert(&self, typed: char) -> Result<(), CdpError> {
        let mut character = [0; 4];
        let text = typed.encode_utf8(&mut character);
        self.browser
            .call_in(
                Some(&self.session),
                "Input.insertText",
                json!({ "text": text }),
            )
            .await
            .map_err(CdpError::from)?;
        let now = self.recordings.now();
        self.recordings
            .note(Some(&self.target), "key", now, json!({}));
        Ok(())
    }

    /// Types `text` out on the window's keyboard, as a person at `pace` would: each key
    /// goes down and up, with Shift where it needs it, and without waiting for the page
    /// to take one in before the next, as `browse` does, which would take a frame or more
    /// a key. A character no key types is inserted.
    pub async fn type_keys(&self, text: &str, pace: Pace) -> Result<(), CdpError> {
        let actor = self.actor();
        let came = Instant::now();
        let mut turn = self.turn.lock().await;
        let (Some(actor), Some(tab)) = (actor, self.tab()) else {
            return Err(CdpError::Protocol(format!(
                "nobody acts in {}",
                self.target
            )));
        };
        self.take(&mut turn, actor, tab, came).await?;
        let gaps = pace
            .keystrokes(text)
            .unwrap_or_else(|| vec![Duration::ZERO; text.chars().count()]);
        let shift = evdev_code("ShiftLeft").expect("a key of the keyboard");
        let mut due = Instant::now();
        // Keys come to the page by another way than the commands do: a character inserted
        // after them waits until they are in.
        let mut keys_on_the_way = false;
        for (typed, gap) in text.chars().zip(gaps) {
            sleep_until(due).await;
            due += gap;
            let key = char_definition(typed)
                .and_then(|(key, shifted)| Some((evdev_code(&key.code)?, shifted)));
            let (Some(window), Some((code, shifted))) = (self.window(), key) else {
                if keys_on_the_way {
                    self.settle().await;
                    keys_on_the_way = false;
                }
                self.insert(typed).await?;
                continue;
            };
            let press = |code, pressed| {
                let input = Input::Key {
                    window,
                    code,
                    pressed,
                };
                if self.presence.input(actor, tab, input) {
                    Ok(())
                } else {
                    let holder = self.presence.held_by_another(actor, tab);
                    let holder = holder.unwrap_or_else(|| "someone".to_owned());
                    Err(CdpError::Protocol(format!(
                        "tab {tab} was taken by {holder} while typing"
                    )))
                }
            };
            if shifted {
                press(shift, true)?;
            }
            press(code, true)?;
            let now = self.recordings.now();
            self.recordings
                .note(Some(&self.target), "key", now, json!({}));
            sleep((gap / 2).min(KEY_HELD)).await;
            press(code, false)?;
            if shifted {
                press(shift, false)?;
            }
            keys_on_the_way = true;
        }
        self.settle().await;
        turn.last = Some((came, Instant::now()));
        Ok(())
    }

    /// Puts the pointer at `x`,`y` at once, for a path whose every step is already timed,
    /// as one drawn a frame at a time: it is neither paced nor waited for.
    pub async fn point_at(&self, x: f64, y: f64) -> Result<(), CdpError> {
        let actor = self.actor();
        let came = Instant::now();
        let mut turn = self.turn.lock().await;
        let (Some(actor), Some(tab), Some(window)) = (actor, self.tab(), self.window()) else {
            return Err(CdpError::Protocol(format!(
                "nobody acts in {}",
                self.target
            )));
        };
        self.take(&mut turn, actor, tab, came).await?;
        let zoom = self.zoom();
        self.input(
            actor,
            tab,
            Input::PointerMotion {
                window,
                x: x * zoom,
                y: y * zoom,
            },
        );
        let now = self.recordings.now();
        self.recordings
            .note(Some(&self.target), "move", now, json!({ "x": x, "y": y }));
        turn.last = Some((came, Instant::now()));
        Ok(())
    }

    fn input(&self, actor: MemberId, tab: u32, input: Input) {
        let at = match &input {
            Input::PointerMotion { x, y, .. } | Input::PointerButton { x, y, .. } => Some((*x, *y)),
            _ => None,
        };
        if self.presence.input(actor, tab, input)
            && let Some((x, y)) = at
        {
            let zoom = self.zoom();
            self.presence.show(Mark {
                member: actor,
                tab,
                what: Shown::Pointer(Some((x / zoom, y / zoom))),
            });
        }
    }

    /// The page's pixels, which a window has more of where the page is narrower than a
    /// window gets.
    fn zoom(&self) -> f64 {
        let targets = self.targets.borrow();
        let target = targets.iter().find(|target| target.id == self.target);
        target.map_or(1.0, |target| target.zoom)
    }

    /// Waits for the tab to be free for `actor`, and takes it: the automation takes a tab
    /// nobody holds, and waits for one a person drives, or another of its callers, until
    /// they are done with it.
    async fn take(
        &self,
        turn: &mut Turn,
        actor: MemberId,
        tab: u32,
        came: Instant,
    ) -> Result<(), CdpError> {
        let waited = Instant::now();
        while !self.presence.hold(actor, tab, true) {
            let refused = turn.refused.is_some_and(|refused| came <= refused);
            if refused || waited.elapsed() >= TAB_FREE_WITHIN {
                turn.refused = Some(Instant::now());
                let holder = self.presence.held_by_another(actor, tab);
                let holder = holder.unwrap_or_else(|| "someone".to_owned());
                return Err(CdpError::Protocol(format!(
                    "tab {tab} is driven by {holder} right now; try again when they are done"
                )));
            }
            sleep(Duration::from_millis(200)).await;
        }
        Ok(())
    }

    /// Waits until the page has seen the input delivered so far, which reaches it by
    /// another way than the commands do: a frame later, it has.
    async fn settle(&self) {
        let frame = self.browser.call_in(
            Some(&self.session),
            "Runtime.evaluate",
            json!({
                "expression": "new Promise((done) => requestAnimationFrame(() => setTimeout(done)))",
                "awaitPromise": true,
            }),
        );
        // A page that is busy or on its way elsewhere has the input no sooner for the
        // waiting: the command is done either way.
        let _ = timeout(INPUT_SETTLES_WITHIN, frame).await;
    }

    /// Gives pointer and key commands to the compositor instead of the page. `None` for
    /// what the compositor has no input for, which goes to the page as it is.
    async fn deliver(&self, actor: MemberId, method: &str, params: &Value) -> Option<()> {
        let window = self.window()?;
        let zoom = self.zoom();
        let (input, settles) = match (method, params["type"].as_str()?) {
            ("Input.dispatchMouseEvent", "mouseMoved") => (
                Input::PointerMotion {
                    window,
                    x: params["x"].as_f64()? * zoom,
                    y: params["y"].as_f64()? * zoom,
                },
                false,
            ),
            ("Input.dispatchMouseEvent", kind @ ("mousePressed" | "mouseReleased")) => (
                Input::PointerButton {
                    window,
                    x: params["x"].as_f64()? * zoom,
                    y: params["y"].as_f64()? * zoom,
                    button: match params["button"].as_str()? {
                        "left" => Button::Left,
                        "right" => Button::Right,
                        "middle" => Button::Middle,
                        "back" => Button::Back,
                        "forward" => Button::Forward,
                        _ => return None,
                    },
                    pressed: kind == "mousePressed",
                },
                true,
            ),
            ("Input.dispatchKeyEvent", kind @ ("keyDown" | "rawKeyDown" | "keyUp")) => (
                Input::Key {
                    window,
                    code: evdev_code(params["code"].as_str()?)?,
                    pressed: kind != "keyUp",
                },
                true,
            ),
            _ => return None,
        };
        // What the input did goes into the journals of the target's recordings.
        let now = self.recordings.now();
        match &input {
            Input::PointerMotion { x, y, .. } => {
                let fields = json!({ "x": x / zoom, "y": y / zoom });
                self.recordings
                    .note(Some(&self.target), "move", now, fields);
            }
            Input::PointerButton {
                x,
                y,
                pressed: true,
                ..
            } => {
                let fields = json!({
                    "x": x / zoom,
                    "y": y / zoom,
                    "button": params["button"],
                    "count": params["clickCount"].as_u64().unwrap_or(1),
                });
                self.recordings
                    .note(Some(&self.target), "press", now, fields);
            }
            Input::Key { pressed: true, .. } => {
                self.recordings
                    .note(Some(&self.target), "key", now, json!({}));
            }
            _ => {}
        }
        let travelled = matches!(input, Input::PointerMotion { .. });
        self.input(actor, self.tab()?, input);
        // A slower pace draws each step of the pointer's way out by as much.
        if travelled {
            let extra = self.pace.get().travel() - 1.0;
            if extra > 0.0 {
                sleep(TRAVEL_STEP.mul_f64(extra)).await;
            }
        }
        // The command is done once the page has seen the input.
        if settles {
            self.settle().await;
        }
        Some(())
    }
}

impl From<cdp::Error> for CdpError {
    fn from(err: cdp::Error) -> Self {
        match err {
            cdp::Error::Refused(message) => Self::Protocol(message),
            cdp::Error::Detached => Self::Protocol(err.to_string()),
            cdp::Error::Gone => Self::Disconnected,
        }
    }
}

#[async_trait]
impl Cdp for TabSession {
    async fn send(
        &self,
        method: &str,
        params: Value,
        session_id: Option<&str>,
    ) -> Result<Value, CdpError> {
        match method {
            TYPE_KEYS => {
                let text = params["text"].as_str().unwrap_or_default();
                let pace = self.pace.get();
                self.type_keys(text, pace).await?;
                return Ok(json!({}));
            }
            POINT_AT => {
                let (x, y) = (params["x"].as_f64(), params["y"].as_f64());
                let (Some(x), Some(y)) = (x, y) else {
                    return Err(CdpError::Protocol("point at x and y".into()));
                };
                self.point_at(x, y).await?;
                return Ok(json!({}));
            }
            _ => {}
        }
        let actor = self.actor();
        let came = Instant::now();
        let mut turn = if method.starts_with("Input.") && session_id.is_none() {
            Some(self.turn.lock().await)
        } else {
            None
        };
        // Input is the tab's holder's.
        if let Some(turn) = &mut turn
            && let Some(tab) = self.tab()
        {
            let Some(actor) = actor else {
                return Err(CdpError::Protocol(format!("nobody acts in tab {tab}")));
            };
            self.take(turn, actor, tab, came).await?;
        }
        // Input that waited goes as far after the input before it as it came after it, so
        // that a travel that waited for the tab still travels.
        if let Some(turn) = &mut turn {
            let now = Instant::now();
            let due = turn.last.and_then(|(before_came, before_went)| {
                let gap = came.saturating_duration_since(before_came);
                (gap < GESTURE_GAP).then_some(before_went + gap)
            });
            // It went when it was due, not when the timer woke a little after: counted
            // from the waking, each input of a gesture would go later than the one before
            // by what the timer overslept, and a long text typed or a long travel slow
            // to a crawl.
            let went = match due {
                Some(due) if due > now => {
                    sleep_until(due).await;
                    due
                }
                _ => now,
            };
            turn.last = Some((came, went));
        }
        let input = matches!(
            method,
            "Input.dispatchMouseEvent" | "Input.dispatchKeyEvent"
        );
        if input
            && session_id.is_none()
            && let Some(actor) = actor
            && self.deliver(actor, method, &params).await.is_some()
        {
            return Ok(json!({}));
        }
        if method == "Input.insertText"
            && session_id.is_none()
            && let Some(text) = params["text"].as_str()
            && self.type_out(text, self.pace.get()).await?
        {
            return Ok(json!({}));
        }
        // Input the page gets as it is goes into the journals too: a key press or a typed
        // character changes too few pixels for the edit to see, and the call it is part of
        // counts only where it starts. What was typed is left out of the journal.
        let kind = match (method, params["type"].as_str()) {
            ("Input.dispatchMouseEvent", Some("mouseWheel")) => Some("wheel"),
            ("Input.dispatchMouseEvent", _) => None,
            ("Input.dispatchKeyEvent", Some("keyDown" | "rawKeyDown"))
            | ("Input.insertText", _) => Some("key"),
            ("Input.dispatchKeyEvent", _) => None,
            _ if method.starts_with("Input.dispatch") || method.starts_with("Input.ime") => {
                Some("input")
            }
            _ => None,
        };
        if let Some(kind) = kind {
            let fields = if kind == "wheel" {
                json!({
                    "x": params["x"],
                    "y": params["y"],
                    "dx": params["deltaX"],
                    "dy": params["deltaY"],
                })
            } else {
                json!({})
            };
            let now = self.recordings.now();
            self.recordings.note(Some(&self.target), kind, now, fields);
        }
        let call = self
            .browser
            .call_in(Some(session_id.unwrap_or(&self.session)), method, params);
        if method != "Page.captureScreenshot" {
            return call.await.map_err(CdpError::from);
        }
        match timeout(DRAWN_WITHIN, call).await {
            Ok(answer) => answer.map_err(CdpError::from),
            Err(_) => {
                let tab = self
                    .tab()
                    .map_or_else(|| self.target.clone(), |tab| tab.to_string());
                Err(CdpError::Protocol(format!(
                    "tab {tab} drew nothing for {} s: its window may show another page",
                    DRAWN_WITHIN.as_secs()
                )))
            }
        }
    }

    fn events(&self) -> broadcast::Receiver<CdpEvent> {
        match &*self.events.lock().expect("not poisoned") {
            Some(events) => events.subscribe(),
            // Closed from the start.
            None => broadcast::channel(1).1,
        }
    }
}
