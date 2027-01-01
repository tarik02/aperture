//! Input for a tab's window, shared by every browser driver.

mod chromium;
mod native;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use aperture_compositor::{Button, Input, WindowId};
use browse_core::{CallOptions, DriverError, DriverResult, Evaluated, Realm, TabDriver, World};
use browse_page::input::char_definition;
use serde_json::{Value, json};
use tokio::{
    sync::{MutexGuard, watch},
    time::{Instant, sleep, sleep_until, timeout},
};

use super::{Attachment, keys::evdev_code};
use crate::{
    live::record::Recordings,
    native::Browser,
    pace::Paced,
    presence::{Mark, MemberId, Presence, Shown},
    targets::Target,
};

/// How long the automation waits for a tab a person drives before it gives up on it.
pub(super) const TAB_FREE_WITHIN: Duration = Duration::from_secs(15);
/// How long the page gets to take in input the compositor delivered, before the command
/// that caused it counts as done.
const INPUT_SETTLES_WITHIN: Duration = Duration::from_millis(500);
/// How long a key typed out is held down at most: no longer than half the wait for the next.
const KEY_HELD: Duration = Duration::from_millis(35);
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

enum Page {
    Chromium(Arc<chromium::Connection>),
    Native {
        driver: Arc<dyn TabDriver>,
        closed: tokio::task::JoinHandle<()>,
    },
}

pub(super) struct TabSession {
    page: Page,
    targets: watch::Receiver<Vec<Target>>,
    recordings: Recordings,
    pace: Paced,
    target: String,
    number: u32,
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
}

impl TabSession {
    pub(super) async fn attach(
        browser: &Browser,
        targets: watch::Receiver<Vec<Target>>,
        recordings: Recordings,
        pace: Paced,
        target: &Target,
        presence: Arc<Presence>,
    ) -> anyhow::Result<Attachment> {
        let page = match browser {
            Browser::Chromium(client) => {
                Page::Chromium(chromium::Connection::attach(client.clone(), &target.id).await?)
            }
            Browser::Native(browser) => {
                let driver = browser.attach(&target.id).await?;
                let mut events = driver.events();
                let closed = tokio::spawn(async move {
                    use tokio::sync::broadcast::error::RecvError;
                    loop {
                        match events.recv().await {
                            Ok(browse_core::PageEvent::Closed(_)) | Err(RecvError::Closed) => break,
                            Ok(_) | Err(RecvError::Lagged(_)) => {}
                        }
                    }
                });
                Page::Native { driver, closed }
            }
        };
        let session = Arc::new(Self {
            page,
            targets,
            recordings,
            pace,
            target: target.id.clone(),
            number: target.tab,
            presence,
            actor: Mutex::new(None),
            acting: Arc::default(),
            turn: tokio::sync::Mutex::default(),
        });
        let driver: Arc<dyn TabDriver> = match &session.page {
            Page::Chromium(connection) => connection.driver(session.clone()),
            Page::Native { driver, .. } => Arc::new(native::Driver {
                inner: driver.clone(),
                tab: session.clone(),
            }),
        };
        Ok(Attachment { session, driver })
    }

    pub fn is_attached(&self) -> bool {
        self.tab().is_some()
            && match &self.page {
                Page::Chromium(connection) => connection.is_attached(),
                Page::Native { closed, .. } => !closed.is_finished(),
            }
    }

    pub async fn evaluate(&self, expression: &str) -> Option<Value> {
        match &self.page {
            Page::Chromium(connection) => connection.evaluate(expression).await,
            Page::Native { driver, .. } => {
                let top = driver
                    .frames()
                    .await
                    .ok()?
                    .into_iter()
                    .find(|frame| frame.parent.is_none())?;
                let realm = Realm {
                    frame: top.id,
                    world: World::Main,
                };
                let options = CallOptions {
                    await_promise: true,
                    ..Default::default()
                };
                match driver
                    .evaluate(&realm, expression, options)
                    .await
                    .ok()?
                    .ok()?
                {
                    Evaluated::Json(value) => Some(value),
                    _ => None,
                }
            }
        }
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
            .find(|target| target.tab == self.number && target.id == self.target)
            .map(|target| target.tab)
    }

    /// The window that shows the tab now.
    fn window(&self) -> Option<WindowId> {
        self.targets
            .borrow()
            .iter()
            .find(|target| target.tab == self.number && target.id == self.target)
            .map(|target| target.window)
    }

    async fn focus_for_text(&self, actor: MemberId, tab: u32) -> DriverResult<()> {
        if let Page::Native { .. } = &self.page {
            let window = self.window().ok_or(DriverError::Stale)?;
            if !self.presence.focus(actor, tab, window) {
                return Err(DriverError::Refused(format!(
                    "tab {tab} is driven by another member"
                )));
            }
            // Wayland clients enable text input after the window gains keyboard focus.
            self.settle().await;
        }
        Ok(())
    }

    async fn insert_text(&self, actor: MemberId, tab: u32, text: &str) -> DriverResult<()> {
        self.focus_for_text(actor, tab).await?;
        let gaps = self
            .pace
            .get()
            .keystrokes(text)
            .filter(|gaps| gaps.len() >= 2);
        let Some(gaps) = gaps else {
            return self.insert(actor, tab, text).await;
        };
        let mut due = Instant::now();
        for (typed, gap) in text.chars().zip(gaps) {
            sleep_until(due).await;
            self.insert(actor, tab, typed.encode_utf8(&mut [0; 4]))
                .await?;
            due += gap;
        }
        Ok(())
    }

    async fn insert(&self, actor: MemberId, tab: u32, text: &str) -> DriverResult<()> {
        match &self.page {
            Page::Chromium(connection) => connection.insert(text).await?,
            Page::Native { .. } => {
                let window = self.window().ok_or(DriverError::Stale)?;
                self.input(
                    actor,
                    tab,
                    Input::Text {
                        window,
                        text: text.to_owned(),
                        composing: false,
                    },
                )?;
            }
        }
        self.recordings
            .note(Some(&self.target), "key", self.recordings.now(), json!({}));
        Ok(())
    }

    /// Types `text` out on the window's keyboard, as a person at `pace` would: each key
    /// goes down and up, with Shift where it needs it, and without waiting for the page
    /// to take one in before the next, as `browse` does, which would take a frame or more
    /// a key. A character no key types is inserted.
    pub async fn type_keys(&self, text: &str) -> DriverResult<()> {
        let actor = self.actor();
        let came = Instant::now();
        let mut turn = self.turn.lock().await;
        let (Some(actor), Some(tab)) = (actor, self.tab()) else {
            return Err(DriverError::Refused(format!(
                "nobody acts in {}",
                self.target
            )));
        };
        self.take(&mut turn, actor, tab, came).await?;
        self.focus_for_text(actor, tab).await?;
        let gaps = self
            .pace
            .get()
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
                self.insert(actor, tab, typed.encode_utf8(&mut [0; 4]))
                    .await?;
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
                    Err(DriverError::Refused(format!(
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
    pub async fn point_at(&self, x: f64, y: f64) -> DriverResult<()> {
        let actor = self.actor();
        let came = Instant::now();
        let mut turn = self.turn.lock().await;
        let (Some(actor), Some(tab), Some(window)) = (actor, self.tab(), self.window()) else {
            return Err(DriverError::Refused(format!(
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
        )?;
        let now = self.recordings.now();
        self.recordings
            .note(Some(&self.target), "move", now, json!({ "x": x, "y": y }));
        turn.last = Some((came, Instant::now()));
        Ok(())
    }

    fn input(&self, actor: MemberId, tab: u32, input: Input) -> DriverResult<()> {
        let at = match &input {
            Input::PointerMotion { x, y, .. } | Input::PointerButton { x, y, .. } => Some((*x, *y)),
            _ => None,
        };
        if !self.presence.input(actor, tab, input) {
            return Err(DriverError::Refused(format!(
                "tab {tab} is driven by another member"
            )));
        }
        if let Some((x, y)) = at {
            let zoom = self.zoom();
            self.presence.show(Mark {
                member: actor,
                tab,
                what: Shown::Pointer(Some((x / zoom, y / zoom))),
            });
        }
        Ok(())
    }

    /// The page's pixels, which a window has more of where the page is narrower than a
    /// window gets.
    fn zoom(&self) -> f64 {
        self.scales().0
    }

    fn scales(&self) -> (f64, f64) {
        let targets = self.targets.borrow();
        let target = targets
            .iter()
            .find(|target| target.tab == self.number && target.id == self.target);
        target.map_or((1.0, 1.0), |target| (target.zoom, target.window_scale))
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
    ) -> DriverResult<()> {
        let waited = Instant::now();
        while !self.presence.hold(actor, tab, true) {
            let refused = turn.refused.is_some_and(|refused| came <= refused);
            if refused || waited.elapsed() >= TAB_FREE_WITHIN {
                turn.refused = Some(Instant::now());
                let holder = self.presence.held_by_another(actor, tab);
                let holder = holder.unwrap_or_else(|| "someone".to_owned());
                return Err(DriverError::Refused(format!(
                    "tab {tab} is driven by {holder} right now; try again when they are done"
                )));
            }
            sleep(Duration::from_millis(200)).await;
        }
        Ok(())
    }

    async fn settle(&self) {
        let frame =
            self.evaluate("new Promise((done) => requestAnimationFrame(() => setTimeout(done)))");
        let _ = timeout(INPUT_SETTLES_WITHIN, frame).await;
    }

    async fn begin(&self) -> DriverResult<(MemberId, u32, MutexGuard<'_, Turn>)> {
        let actor = self
            .actor()
            .ok_or_else(|| DriverError::Refused(format!("nobody acts in {}", self.target)))?;
        let came = Instant::now();
        let mut turn = self.turn.lock().await;
        let tab = self.tab().ok_or(DriverError::Stale)?;
        self.take(&mut turn, actor, tab, came).await?;
        // Input that waited goes as far after the input before it as it came after it, so
        // that a travel that waited for the tab still travels.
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
        Ok((actor, tab, turn))
    }

    async fn deliver(
        &self,
        actor: MemberId,
        tab: u32,
        input: Input,
        count: u64,
    ) -> DriverResult<()> {
        let (zoom, window_scale) = self.scales();
        let now = self.recordings.now();
        let travelled = matches!(input, Input::PointerMotion { .. });
        let settles = matches!(input, Input::PointerButton { .. } | Input::Key { .. });
        let note = match &input {
            Input::PointerMotion { x, y, .. } => {
                Some(("move", json!({ "x": x / zoom, "y": y / zoom })))
            }
            Input::PointerButton {
                x,
                y,
                button,
                pressed: true,
                ..
            } => {
                let button = match button {
                    Button::Left => "left",
                    Button::Right => "right",
                    Button::Middle => "middle",
                    Button::Back => "back",
                    Button::Forward => "forward",
                };
                Some((
                    "press",
                    json!({
                        "x": x / zoom,
                        "y": y / zoom,
                        "scale": zoom * window_scale,
                        "button": button,
                        "count": count,
                    }),
                ))
            }
            Input::PointerScroll { x, y, dx, dy, .. } => Some((
                "wheel",
                json!({ "x": x / zoom, "y": y / zoom, "dx": dx, "dy": dy }),
            )),
            Input::Key { pressed: true, .. } => Some(("key", json!({}))),
            _ => None,
        };
        self.input(actor, tab, input)?;
        if let Some((kind, fields)) = note {
            self.recordings.note(Some(&self.target), kind, now, fields);
        }
        if travelled {
            let extra = self.pace.get().travel() - 1.0;
            if extra > 0.0 {
                sleep(TRAVEL_STEP.mul_f64(extra)).await;
            }
        } else if settles {
            self.settle().await;
        }
        Ok(())
    }
}
