//! The session's browser targets: its pages, each joined to the window that shows it.
//!
//! Chromium puts several tabs in one window, and only the active one draws there, so a
//! window alone says nothing about a page. The session's extension keeps every page in a
//! window of its own and reports here, through its native messaging host, what it does:
//!
//! 1. `binding.prepare` with a nonce, before it opens a window: the compositor tags the next
//!    window with the nonce.
//! 2. `binding.bind` with the nonce, Chromium's id of the window it opened and the tab it
//!    will move there: the tagged window is that Chromium window.
//! 3. `window.settled` once the tab is alone in the window.
//!
//! A window is bound without a tab where the extension keeps one ready for the next tab it
//! moves, and where a page is opened here in a window of its own: `window.claim` names the
//! tab such a window holds, and the extension leaves that tab where it is. Windows open one
//! at a time, from `binding.prepare` until the window is bound, as the compositor tags only
//! the next window to open.
//!
//! A settled window that DevTools says holds exactly one page is a target, named by the
//! page's DevTools target id. Windows that are not, such as one a tab is still moving out
//! of, are shown to nobody.
//!
//! A page the extension leaves in another's window for long is opened again here, in a
//! window of its own, and the one left is closed: in the window of a target it would be
//! what the target's window shows, and what is given to the target would go to it.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Context, bail, ensure};
use aperture_compositor::{Handle, Viewport, WindowId};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    sync::{OwnedMutexGuard, watch},
    time::{Instant, sleep, timeout},
};
use tracing::{debug, info, warn};

use crate::{cdp, live::sound::Sound};

const MESSAGE_LIMIT: usize = 1024 * 1024;
/// How long the extension waits for a window it opened, or a tab it moved, to show up here.
const SETTLE_WITHIN: Duration = Duration::from_secs(5);
/// Pages change their titles and close without the extension saying so.
const RECONCILE_EVERY: Duration = Duration::from_millis(500);
/// How long a page may be in a window it is not alone in before it is opened again in
/// one of its own: the extension takes a moment for each tab it moves, and at most twice
/// `SETTLE_WITHIN` for one.
const STRAY_FOR: Duration = Duration::from_secs(10);
/// The browser's id of the tab of a window bound before its tab is known: one the extension
/// keeps ready, and one opened here, whose tab only the extension knows.
const UNKNOWN_TAB: i64 = -1;

/// The narrowest the browser makes a window, in logical pixels: asked for less, it stays
/// this wide. A narrower page is drawn larger into a window this wide.
pub const NARROWEST: u32 = 500;

/// The viewport a tab gets when it comes to be shown as on a phone and nobody gave it one.
const PHONE: Viewport = Viewport {
    width: 412,
    height: 915,
    scale: 2.625,
};

/// How a tab's pages are shown, as it is set.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// As on what whoever holds the tab uses: as on a phone once someone holds it from
    /// one, as on a desktop once someone holds it from anything else.
    #[default]
    Auto,
    Desktop,
    Mobile,
}

/// The tab's lifetime, independent of whether it can currently take input.
#[derive(Clone, PartialEq, Eq)]
pub struct Tab {
    pub id: String,
    pub tab: u32,
    pub title: String,
    pub url: String,
    pub opener: Option<String>,
    pub bound: bool,
}

/// A page and the window that shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    /// The page's id for this run: a CDP target, BiDi context or WebKit view.
    pub id: String,
    /// The tab's number, which stays the tab's when the session is suspended and resumed.
    pub tab: u32,
    /// The browser's own id of the tab, which the session's extensions know it by.
    pub browser_tab: i64,
    pub window: WindowId,
    pub title: String,
    pub url: String,
    /// The page's viewport, in its logical pixels.
    pub width: u32,
    pub height: u32,
    /// Pixels to a logical pixel of the page.
    pub scale: f64,
    /// How many logical pixels of the window one of the page takes: more than one for a
    /// page narrower than a window gets.
    pub zoom: f64,
    /// Picture pixels per logical window pixel, which can differ from the page's scale.
    pub window_scale: f64,
    pub mode: Mode,
    /// The page is shown as on a phone: what the mode comes to.
    pub mobile: bool,
    /// Whether the page's current document loaded as on a phone.
    pub loaded_mobile: bool,
    /// How many times the page was to load again for being shown another way.
    pub loads: u32,
    /// The page that opened this one, where a page did.
    pub opener: Option<String>,
    /// The page has a size of its own, which watching it does not change: the automation
    /// or the session's routes gave it one, and nobody who held the tab sized it since.
    pub own: bool,
}

/// How a tab that is yet to come is shown from its start.
#[derive(Debug, Clone, Copy)]
pub struct Like {
    pub mode: Mode,
    pub mobile: bool,
    /// The page's viewport, for one shown as on a phone or of a size of its own.
    pub viewport: Option<Viewport>,
    pub own: bool,
}

impl Like {
    /// As whoever asks for the tab says: in a mode, for someone who uses a phone or not,
    /// which is what `Mode::Auto` comes to until someone holds the tab, and of a size of
    /// its own where one is given, by its width, its height and maybe its scale.
    pub fn asked(mode: Mode, phone: bool, size: Option<(u32, u32, Option<f64>)>) -> Self {
        let mobile = match mode {
            Mode::Desktop => false,
            Mode::Mobile => true,
            Mode::Auto => phone,
        };
        Self {
            mode,
            mobile,
            viewport: size.map(|(width, height, scale)| Viewport {
                width,
                height,
                scale: scale.unwrap_or(if mobile { PHONE.scale } else { 1.0 }),
            }),
            own: size.is_some(),
        }
    }

    /// As the target is shown, but for a size of its own: a tab someone opens is theirs
    /// to size.
    pub fn of(target: &Target) -> Self {
        Self {
            mode: target.mode,
            mobile: target.mobile,
            own: false,
            viewport: (target.mobile || !target.own).then_some(Viewport {
                width: target.width,
                height: target.height,
                scale: target.scale,
            }),
        }
    }

    pub fn needs_emulation(&self) -> bool {
        self.mobile || self.viewport.is_some_and(|page| page.width < NARROWEST)
    }

    fn window_viewport(&self) -> Option<Viewport> {
        let page = self.viewport.or(self.mobile.then_some(PHONE))?.bounded();
        Some(chromium_window(page, self.mobile))
    }
}

fn window_zoom(page: Viewport) -> f64 {
    (f64::from(NARROWEST) / f64::from(page.width)).max(1.0)
}

fn chromium_window(page: Viewport, mobile: bool) -> Viewport {
    if page.width >= NARROWEST {
        return page;
    }
    let zoom = window_zoom(page);
    let scale = page.scale / zoom;
    Viewport {
        width: NARROWEST,
        height: (f64::from(page.height) * zoom).round() as u32,
        // Chromium rounds the desktop viewport through the window's device pixels.
        scale: if mobile { scale } else { scale.ceil() },
    }
}

/// The target a tab's number or a target's id names, as whoever names one may give
/// either.
pub fn named<'a>(targets: &'a [Target], named: &str) -> Option<&'a Target> {
    let tab = named.parse::<u32>().ok();
    targets
        .iter()
        .find(|target| Some(target.tab) == tab || target.id.eq_ignore_ascii_case(named))
}

#[derive(Deserialize)]
struct Request {
    id: String,
    #[serde(flatten)]
    kind: Kind,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Kind {
    #[serde(rename = "binding.prepare")]
    Prepare { nonce: String },
    #[serde(rename = "binding.cancel")]
    Cancel { nonce: String },
    #[serde(rename = "binding.bind", rename_all = "camelCase")]
    Bind {
        nonce: String,
        window_id: i64,
        tab_id: i64,
        /// The tab of the page that opened this one, where the extension opened it for
        /// that page: the browser does not know it as its opener.
        #[serde(default)]
        opener_tab_id: Option<i64>,
    },
    #[serde(rename = "window.claim", rename_all = "camelCase")]
    Claim {
        window_id: i64,
        tab_id: i64,
        #[serde(default)]
        opener_tab_id: Option<i64>,
    },
    #[serde(rename = "window.settled", rename_all = "camelCase")]
    Settled { window_id: i64, tab_id: i64 },
    #[serde(rename = "window.closed", rename_all = "camelCase")]
    Closed { window_id: i64 },
}

/// A Chromium window opened for one tab.
struct Binding {
    tab: i64,
    window: WindowId,
    settled: bool,
    /// The page that opened the tab, where the browser does not know it as its opener.
    opener: Option<String>,
}

struct Ready {
    chromium: bool,
    /// Chromium's id of the window.
    chromium_window: i64,
    window: WindowId,
    title: String,
    url: String,
    tab: u32,
    browser_tab: i64,
    opener: Option<String>,
    mode: Mode,
    mobile: bool,
    /// Whether the page's current document loaded as on a phone.
    loaded_mobile: bool,
    /// The page's viewport as it was last given here; the window's own without.
    asked: Option<Viewport>,
    /// The viewport the tab had before it came to be shown as on a phone.
    desktop: Option<Viewport>,
    loads: u32,
    /// The page has a size of its own, which only whoever holds the tab changes.
    own: bool,
}

impl Ready {
    fn tab(&self, id: &str, bound: bool) -> Tab {
        Tab {
            id: id.to_owned(),
            tab: self.tab,
            title: self.title.clone(),
            url: self.url.clone(),
            opener: self.opener.clone(),
            bound,
        }
    }

    /// How a tab the page opens is shown from its start: as this one is, and of its size
    /// where that is a phone's or its own.
    fn like(&self) -> Like {
        Like {
            mode: self.mode,
            mobile: self.mobile,
            viewport: self.asked,
            own: self.own,
        }
    }

    /// The page's viewport where it is narrower than a window gets.
    fn narrow(&self) -> Option<Viewport> {
        self.asked
            .filter(|asked| self.chromium && asked.width < NARROWEST)
    }

    /// Takes a viewport for the page, and gives the one its window gets for it.
    fn place(&mut self, asked: Viewport) -> Viewport {
        let asked = asked.bounded();
        self.asked = Some(asked);
        if self.chromium {
            chromium_window(asked, self.mobile)
        } else {
            asked
        }
    }

    /// Shows the page as on a phone, or no longer: gives the viewport its window gets,
    /// when that changes how it is shown. `now` is the page's viewport as it is.
    fn show(&mut self, mobile: bool, now: Viewport, otherwise: Viewport) -> Option<Viewport> {
        if self.mobile == mobile {
            return None;
        }
        self.mobile = mobile;
        let next = if mobile {
            // A phone may have sized the tab before taking it. Only a size of the
            // tab's own is then a desktop viewport to come back to.
            let asked = self.asked.filter(|asked| asked.width < NARROWEST);
            self.desktop = (self.own || asked.is_none()).then_some(now);
            asked.unwrap_or(PHONE)
        } else {
            self.desktop.take().unwrap_or(otherwise)
        };
        Some(self.place(next))
    }
}

/// What is kept of a tab from one run of the session to the next: the browser brings the
/// tab back, and it is told from the others by its page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct KeptTab {
    tab: u32,
    url: String,
    /// The viewport of the tab's page.
    width: u32,
    height: u32,
    scale: f64,
    mode: Mode,
    mobile: bool,
    #[serde(default)]
    own: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Kept {
    /// The last number a tab was given: none is given twice.
    last: u32,
    tabs: Vec<KeptTab>,
    /// The tab that was watched last: by someone who watches the session, or where its
    /// automation acted.
    #[serde(default)]
    watched: Option<u32>,
}

#[derive(Default)]
struct State {
    bindings: HashMap<i64, Binding>,
    ready: HashMap<String, Ready>,
    unbound: HashMap<String, Ready>,
    /// The tabs in the strip's order, by their numbers.
    order: Vec<u32>,
    last_tab: u32,
    /// The tab that was watched last, which stays it for as long as the session has it.
    watched: Option<u32>,
    /// The tabs of the session's last run that the browser has yet to bring back.
    returning: Vec<KeptTab>,
    /// What the file of kept tabs holds.
    kept: Kept,
    /// The tabs are kept as they are, whatever becomes of them: the session is ending.
    frozen: bool,
    /// How pages that are yet to be targets are shown once they are, by their ids.
    expected: HashMap<String, Like>,
    /// Which tab a page that is yet to be a target opens right after, by its id.
    after: HashMap<String, u32>,
    /// Since when pages that are not targets have been in a window, by their ids.
    strays: HashMap<String, Instant>,
    /// Those of them to open again in windows of their own.
    due: Vec<Stray>,
    /// The page each page opened again here was replaced with, by the id of the one left.
    replaced: HashMap<String, String>,
    /// How many windows are being opened here, which the extension may come to claim
    /// before they are bound.
    opening: u32,
}

impl State {
    /// The page whose tab the browser knows by `tab`.
    fn page_of_tab(&self, tab: i64) -> Option<String> {
        self.ready
            .iter()
            .find(|(_, ready)| ready.browser_tab == tab)
            .map(|(id, _)| id.clone())
    }

    /// Where `tab` stands in the strip, for sorting.
    fn position(&self, tab: u32) -> (usize, u32) {
        let at = self
            .order
            .iter()
            .position(|&one| one == tab)
            .unwrap_or(usize::MAX);
        (at, tab)
    }

    /// Puts `tab` into the strip's order if it is not already there: right after `after`
    /// where named and present, otherwise at the end.
    fn place_in(order: &mut Vec<u32>, tab: u32, after: Option<u32>) {
        if order.contains(&tab) {
            return;
        }
        if let Some(at) = after.and_then(|after| order.iter().position(|&one| one == after)) {
            order.insert(at + 1, tab);
        } else {
            order.push(tab);
        }
    }

    /// Moves `tab` before `before`, or to the end when none is named. Tells whether the
    /// order changed.
    fn move_tab(&mut self, tab: u32, before: Option<u32>) -> bool {
        if !self.ready.values().any(|ready| ready.tab == tab) {
            return false;
        }
        if !self.order.contains(&tab) {
            self.order.push(tab);
        }
        if before == Some(tab) {
            return false;
        }
        if let Some(before) = before
            && !self.order.contains(&before)
        {
            return false;
        }
        let previous = self.order.clone();
        self.order.retain(|&one| one != tab);
        if let Some(at) = before.and_then(|before| self.order.iter().position(|&one| one == before))
        {
            self.order.insert(at, tab);
        } else {
            self.order.push(tab);
        }
        self.order != previous
    }

    /// Drops tabs from the strip's order that are neither open nor still returning.
    fn prune_order(&mut self) {
        if self.frozen {
            return;
        }
        self.order.retain(|tab| {
            self.ready
                .values()
                .chain(self.unbound.values())
                .any(|ready| ready.tab == *tab)
                || self.returning.iter().any(|kept| kept.tab == *tab)
        });
    }
}

/// A page the extension did not give a window of its own.
struct Stray {
    id: String,
    url: String,
    opener: Option<String>,
}

/// How long the browser has to bring back the tabs of the session's last run. A tab that
/// opens later is a new one, whatever its page.
const RETURN_WITHIN: Duration = Duration::from_secs(30);

struct Inner {
    compositor: Handle,
    browser: watch::Receiver<Option<cdp::Client>>,
    state: Mutex<State>,
    /// One pass at a time: passes read the browser's targets and then change the state.
    reconciling: tokio::sync::Mutex<()>,
    targets: watch::Sender<Vec<Target>>,
    open: watch::Sender<Vec<Tab>>,
    events: crate::events::Events,
    /// Where the tabs are kept between runs.
    kept: PathBuf,
    /// What the extension tells of the tabs' sound goes here.
    sound: Arc<Sound>,
    /// The viewport a tab starts with.
    viewport: Viewport,
    /// Held while a window opens, until it is bound.
    windows: Arc<tokio::sync::Mutex<()>>,
}

/// Counts a window that is being opened here for as long as it lives.
struct Opening<'a>(&'a Mutex<State>);

impl<'a> Opening<'a> {
    fn start(state: &'a Mutex<State>) -> Self {
        state.lock().expect("not poisoned").opening += 1;
        Self(state)
    }
}

impl Drop for Opening<'_> {
    fn drop(&mut self) {
        self.0.lock().expect("not poisoned").opening -= 1;
    }
}

/// The session's tabs, for giving them another viewport and another way to be shown.
#[derive(Clone)]
pub struct Tabs(Arc<Inner>);

impl Tabs {
    pub fn events(&self) -> &crate::events::Events {
        &self.0.events
    }

    pub fn between_windows(&self, name: &str) -> bool {
        let tab = name.parse::<u32>().ok();
        self.0
            .open
            .borrow()
            .iter()
            .any(|t| !t.bound && (Some(t.tab) == tab || t.id.eq_ignore_ascii_case(name)))
    }

    /// Gives the target's page a viewport, as near to the one asked for as it can be
    /// given; it keeps its scale when none is named. Without a holder the size is the
    /// page's own, which watching it does not change.
    pub fn resize(
        &self,
        target: &str,
        width: u32,
        height: u32,
        scale: Option<f64>,
        holder_phone: Option<bool>,
    ) -> Option<Viewport> {
        let mut page = None;
        self.0.change(target, |ready, now, otherwise| {
            // A resize can take the lease. Apply the holder's mode before their chosen
            // size, or the presence update that follows can replace it with a default.
            if let Some(phone) = holder_phone
                && ready.mode == Mode::Auto
            {
                ready.show(phone, now, otherwise);
            }
            ready.own = holder_phone.is_none();
            let scale = scale.unwrap_or(now.scale);
            let placed = ready.place(Viewport {
                width,
                height,
                scale,
            });
            page = ready.asked;
            Some(placed)
        });
        page
    }

    pub async fn wait_for_window(&self, target: &Target) -> anyhow::Result<()> {
        if target.zoom > 1.0 {
            let page = Viewport {
                width: target.width,
                height: target.height,
                scale: target.scale,
            };
            let placed = chromium_window(page, target.mobile).bounded();
            self.0
                .compositor
                .windows()
                .wait_for(|windows| {
                    windows.iter().any(|window| {
                        window.id == target.window
                            && (window.width, window.height, window.scale)
                                == (placed.width, placed.height, placed.scale)
                    })
                })
                .await?;
        }
        Ok(())
    }

    /// Takes the target's size of its own away: it gets the one a tab starts with, a
    /// phone's where it is shown as on one, and whoever comes to hold or watch it sizes
    /// it from there. Gives the page's viewport, or none when there is no such target.
    pub fn unsize(&self, target: &str) -> Option<Viewport> {
        let mut page = None;
        self.0.change(target, |ready, _, otherwise| {
            ready.own = false;
            ready.desktop = None;
            let placed = ready.place(if ready.mobile { PHONE } else { otherwise });
            page = ready.asked;
            Some(placed)
        });
        page
    }

    /// Sets how the target's pages are shown. `phone` is whether whoever sets it uses a
    /// phone, which is what `Mode::Auto` comes to; without, the tab stays as it is shown.
    /// Where that changes how it is shown and `reload` is set, its page loads again.
    /// False when there is no such target.
    pub fn set_mode(&self, target: &str, mode: Mode, phone: Option<bool>, reload: bool) -> bool {
        self.0.change(target, |ready, now, otherwise| {
            ready.mode = mode;
            let mobile = match mode {
                Mode::Desktop => false,
                Mode::Mobile => true,
                Mode::Auto => phone.unwrap_or(ready.mobile),
            };
            let placed = ready.show(mobile, now, otherwise);
            if placed.is_some() && reload {
                ready.loads += 1;
            }
            placed
        })
    }

    /// Someone holds the target's tab, from a phone or not: a tab that goes by its holder
    /// is shown as on what they use. The page it has is left as it loaded.
    pub fn drive(&self, target: &str, phone: bool) {
        self.0.change(target, |ready, now, otherwise| {
            (ready.mode == Mode::Auto)
                .then(|| ready.show(phone, now, otherwise))
                .flatten()
        });
    }

    /// Notes whether the target's current document loaded as on a phone.
    pub fn loaded(&self, target: &str, mobile: bool) {
        let changed = {
            let mut state = self.0.state.lock().expect("not poisoned");
            let Some(ready) = state.ready.get_mut(target) else {
                return;
            };
            let changed = ready.loaded_mobile != mobile;
            ready.loaded_mobile = mobile;
            changed
        };
        if changed {
            self.0.publish();
        }
    }

    /// Keeps pages from becoming targets until it is dropped: a tab that is being opened
    /// is told how it is to be shown before it is one, or it would come as a desktop's.
    pub async fn opening(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.0.reconciling.lock().await
    }

    /// Opens a tab in a window of its own, without the extension moving it to one, and
    /// gives its page, which is shown `like` that where given and placed right after
    /// `after` where given.
    pub async fn open(
        &self,
        url: &str,
        like: Option<Like>,
        after: Option<u32>,
    ) -> anyhow::Result<String> {
        self.0.open_window(url, None, like, after).await
    }

    /// The page, which is yet to be a target, is shown this way once it is one.
    pub fn expect(&self, page: String, like: Like) {
        let mut state = self.0.state.lock().expect("not poisoned");
        state.expected.insert(page, like);
    }

    /// The page, which is yet to be a target, opens right after `after` once it is one.
    pub fn place_after(&self, page: String, after: u32) {
        let mut state = self.0.state.lock().expect("not poisoned");
        state.after.insert(page, after);
    }

    /// Moves `tab` before `before`, or to the end of the strip when none is named.
    pub fn move_tab(&self, tab: u32, before: Option<u32>) {
        let changed = self
            .0
            .state
            .lock()
            .expect("not poisoned")
            .move_tab(tab, before);
        if changed {
            self.0.publish();
        }
    }

    /// The tab is the one watched last, as someone chose it to watch or the session's
    /// automation acted in it.
    pub fn watch(&self, tab: u32) {
        {
            let mut state = self.0.state.lock().expect("not poisoned");
            // What the browser does as it closes is nobody's choice.
            if state.frozen || state.watched == Some(tab) {
                return;
            }
            state.watched = Some(tab);
        }
        self.0.publish();
    }

    /// The tab that was watched last, where the session still has it.
    pub fn watched(&self) -> Option<u32> {
        self.0.state.lock().expect("not poisoned").watched
    }

    /// The page a page is now: another, where it was opened again in a window of its own.
    pub fn known_as(&self, page: &str) -> String {
        let state = self.0.state.lock().expect("not poisoned");
        let mut page = page;
        while let Some(next) = state.replaced.get(page) {
            page = next;
        }
        page.to_owned()
    }
}

pub struct Registry {
    inner: Arc<Inner>,
    browser: watch::Sender<Option<cdp::Client>>,
}

impl Registry {
    /// Listens for the extension on `socket`. Targets come once the browser is attached.
    /// The tabs are kept in the file `kept` from one run of the session to the next.
    pub fn bind(
        socket: &Path,
        compositor: Handle,
        kept: PathBuf,
        sound: Arc<Sound>,
        viewport: Viewport,
    ) -> std::io::Result<Self> {
        // The socket an earlier run left; binding says what else is in the way.
        let _ = std::fs::remove_file(socket);
        let listener = UnixListener::bind(socket)?;
        let (browser, attached) = watch::channel(None);
        // Tabs whose numbers are not known again would be given numbers that were theirs.
        let before: Kept = match std::fs::read(&kept) {
            Ok(read) => serde_json::from_slice(&read).map_err(std::io::Error::other)?,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Kept::default(),
            Err(err) => return Err(err),
        };
        let state = State {
            order: before.tabs.iter().map(|tab| tab.tab).collect(),
            last_tab: before.last,
            watched: before.watched,
            returning: before.tabs.clone(),
            kept: before,
            ..State::default()
        };
        let inner = Arc::new(Inner {
            compositor,
            browser: attached,
            state: Mutex::new(state),
            reconciling: tokio::sync::Mutex::default(),
            targets: watch::Sender::new(Vec::new()),
            open: watch::Sender::new(Vec::new()),
            events: Default::default(),
            kept,
            sound,
            viewport,
            windows: Arc::default(),
        });

        tokio::spawn({
            let inner = inner.clone();
            async move {
                loop {
                    let stream = match listener.accept().await {
                        Ok((stream, _)) => stream,
                        Err(err) => {
                            warn!("the extension's socket took no connection: {err}");
                            sleep(RECONCILE_EVERY).await;
                            continue;
                        }
                    };
                    let inner = inner.clone();
                    tokio::spawn(async move {
                        if let Err(err) = inner.serve(stream).await {
                            warn!("the extension's connection ended: {err:#}");
                        }
                        inner.sound.untap();
                    });
                }
            }
        });
        tokio::spawn({
            let inner = Arc::downgrade(&inner);
            async move {
                // What the last pass failed of, told once for as long as it stays the same.
                let mut failing: Option<String> = None;
                loop {
                    sleep(RECONCILE_EVERY).await;
                    let Some(inner) = inner.upgrade() else {
                        return;
                    };
                    // Nothing to bring in line before there is a browser to ask.
                    if inner.browser.borrow().is_none() {
                        continue;
                    }
                    let failed = inner.reconcile().await.err().map(|err| format!("{err:#}"));
                    if let Some(err) = failed.as_ref().filter(|_| failed != failing) {
                        warn!("failed to reconcile targets: {err}");
                    }
                    failing = failed;
                    let due = std::mem::take(&mut inner.state.lock().expect("not poisoned").due);
                    for stray in due {
                        let page = stray.id.clone();
                        if let Err(err) = inner.rescue(stray).await {
                            warn!(
                                page,
                                "a page left in another's window was not opened again in one of its own: {err:#}"
                            );
                        }
                    }
                }
            }
        });
        Ok(Self { inner, browser })
    }

    pub fn attach(&self, browser: &crate::native::Browser) {
        match browser {
            crate::native::Browser::Chromium(client) => {
                self.browser.send_replace(Some(client.clone()));
            }
            crate::native::Browser::Native(native) => {
                tokio::spawn(self.inner.clone().follow_native(native.pages()));
            }
        }
        let inner = Arc::downgrade(&self.inner);
        tokio::spawn(async move {
            sleep(RETURN_WITHIN).await;
            if let Some(inner) = inner.upgrade() {
                {
                    let mut state = inner.state.lock().expect("not poisoned");
                    state.returning.clear();
                    state.prune_order();
                }
                inner.publish();
            }
        });
    }

    /// Keeps the tabs as they are now for the session's next run, whatever becomes of
    /// them from here on: the browser takes them down one by one as it closes.
    pub fn freeze(&self) {
        self.inner.state.lock().expect("not poisoned").frozen = true;
    }

    pub fn targets(&self) -> watch::Receiver<Vec<Target>> {
        self.inner.targets.subscribe()
    }

    pub fn open_tabs(&self) -> watch::Receiver<Vec<Tab>> {
        self.inner.open.subscribe()
    }

    pub fn tabs(&self) -> Tabs {
        Tabs(self.inner.clone())
    }
}

impl Inner {
    async fn follow_native(self: Arc<Self>, mut pages: watch::Receiver<crate::native::Pages>) {
        let mut windows = self.compositor.windows();
        loop {
            {
                let _turn = match self.reconciling.try_lock() {
                    Ok(turn) => turn,
                    Err(_) => {
                        // Opening another page must not delay withdrawing a shared window.
                        {
                            let views = pages.borrow_and_update();
                            self.state.lock().expect("not poisoned").withdraw(&views);
                        }
                        self.publish();
                        tokio::select! {
                            turn = self.reconciling.lock() => turn,
                            changed = pages.changed() => if changed.is_ok() { continue } else { return },
                        }
                    }
                };
                self.native_pages(&pages.borrow_and_update());
            }
            loop {
                tokio::select! {
                    changed = pages.changed() => if changed.is_ok() { break } else { return },
                    changed = windows.changed() => if changed.is_ok() { self.publish(); } else { return },
                }
            }
        }
    }

    fn native_pages(&self, views: &crate::native::Pages) {
        let placed = self
            .state
            .lock()
            .expect("not poisoned")
            .settle_native(views);
        for (window, viewport) in placed {
            self.compositor.set_viewport(window, viewport);
        }
        self.publish();
    }

    /// Changes how a target is shown: `change` is given the target, its page's viewport
    /// as it is and the one a tab starts with, and gives the viewport the target's window
    /// gets when that is another. False when there is no such target.
    fn change(
        &self,
        target: &str,
        change: impl FnOnce(&mut Ready, Viewport, Viewport) -> Option<Viewport>,
    ) -> bool {
        let placed = {
            let windows = self.compositor.windows();
            let windows = windows.borrow();
            let mut state = self.state.lock().expect("not poisoned");
            let Some(ready) = state.ready.get_mut(target) else {
                return false;
            };
            let Some(window) = windows.iter().find(|window| window.id == ready.window) else {
                return false;
            };
            let now = ready.narrow().unwrap_or(Viewport {
                width: window.width,
                height: window.height,
                scale: window.scale,
            });
            change(ready, now, self.viewport).map(|placed| (ready.window, placed))
        };
        if let Some((window, placed)) = placed {
            self.compositor.set_viewport(window, placed);
        }
        self.publish();
        true
    }

    /// Requests and their answers are framed as Chromium frames native messages: the
    /// length, in the machine's byte order, then JSON. What the extension tells of the
    /// tabs' sound comes the same way, and is not answered.
    async fn serve(&self, mut stream: UnixStream) -> anyhow::Result<()> {
        // The windows the extension is opening, beside which nobody opens another until
        // they are bound, or until the extension's host is gone.
        let mut held = HashMap::new();
        loop {
            let mut length = [0; 4];
            match stream.read_exact(&mut length).await {
                Ok(_) => {}
                // The extension's host ended, between two messages.
                Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(()),
                Err(err) => return Err(err.into()),
            }
            let length = u32::from_ne_bytes(length) as usize;
            ensure!(length <= MESSAGE_LIMIT, "a message of {length} bytes");
            let mut body = vec![0; length];
            stream.read_exact(&mut body).await?;

            let message: Value = serde_json::from_slice(&body)?;
            let of_sound = message["type"]
                .as_str()
                .is_some_and(|kind| kind.starts_with("sound."));
            if of_sound {
                if let Err(err) = self.sound.told(message) {
                    warn!("the extension said something odd about a tab's sound: {err:#}");
                }
                continue;
            }
            let answer = match serde_json::from_value::<Request>(message) {
                Ok(request) => {
                    // A window the extension asks about is often one it is to move a tab
                    // out of, as the one the browser starts with.
                    let asks = matches!(request.kind, Kind::Claim { .. });
                    match self.handle(request.kind, &mut held).await {
                        Ok(()) => json!({ "id": request.id, "ok": true }),
                        Err(err) if asks => {
                            debug!("the extension's window stays the extension's: {err:#}");
                            json!({ "id": request.id, "ok": false, "error": format!("{err:#}") })
                        }
                        Err(err) => {
                            warn!("refused the extension: {err:#}");
                            json!({ "id": request.id, "ok": false, "error": format!("{err:#}") })
                        }
                    }
                }
                Err(err) => {
                    warn!("the extension asked for what is not understood: {err}");
                    json!({ "id": "", "ok": false, "error": err.to_string() })
                }
            };
            let answer = answer.to_string();
            stream
                .write_all(&(answer.len() as u32).to_ne_bytes())
                .await?;
            stream.write_all(answer.as_bytes()).await?;
        }
    }

    async fn handle(
        &self,
        kind: Kind,
        held: &mut HashMap<String, OwnedMutexGuard<()>>,
    ) -> anyhow::Result<()> {
        match kind {
            Kind::Prepare { nonce } => {
                let turn = timeout(SETTLE_WITHIN, self.windows.clone().lock_owned())
                    .await
                    .context("another window is still opening")?;
                self.compositor.expect(nonce.clone(), None).await?;
                held.insert(nonce, turn);
                Ok(())
            }
            Kind::Cancel { nonce } => {
                self.compositor.forget(nonce.clone());
                held.remove(&nonce);
                Ok(())
            }
            Kind::Bind {
                nonce,
                window_id,
                tab_id,
                opener_tab_id,
            } => {
                let window = self.tagged(&nonce).await;
                held.remove(&nonce);
                let window = window?;
                let mut state = self.state.lock().expect("not poisoned");
                let opener = opener_tab_id.and_then(|tab| state.page_of_tab(tab));
                state.bindings.insert(
                    window_id,
                    Binding {
                        tab: tab_id,
                        window,
                        settled: false,
                        opener,
                    },
                );
                Ok(())
            }
            Kind::Claim {
                window_id,
                tab_id,
                opener_tab_id,
            } => {
                // A window opened here may come to the extension before it is bound.
                let deadline = Instant::now() + SETTLE_WITHIN;
                loop {
                    {
                        let mut state = self.state.lock().expect("not poisoned");
                        let state = &mut *state;
                        let opener = opener_tab_id.and_then(|tab| state.page_of_tab(tab));
                        if let Some(binding) = state.bindings.get_mut(&window_id) {
                            ensure!(
                                binding.tab == UNKNOWN_TAB || binding.tab == tab_id,
                                "window {window_id} is tab {}'s",
                                binding.tab
                            );
                            binding.tab = tab_id;
                            binding.opener = binding.opener.take().or(opener);
                            for ready in state.ready.values_mut() {
                                if ready.chromium_window == window_id {
                                    ready.browser_tab = tab_id;
                                }
                            }
                            break;
                        }
                        if state.opening == 0 || Instant::now() >= deadline {
                            bail!("window {window_id} is not the session's");
                        }
                    }
                    sleep(Duration::from_millis(25)).await;
                }
                self.publish();
                Ok(())
            }
            Kind::Settled { window_id, tab_id } => {
                {
                    let mut state = self.state.lock().expect("not poisoned");
                    match state.bindings.get_mut(&window_id) {
                        Some(binding) if binding.tab == tab_id => binding.settled = true,
                        _ => bail!("window {window_id} has no binding for tab {tab_id}"),
                    }
                }
                // The extension goes on once the window is a target, so that it never
                // leaves a page without one for longer than it must.
                let deadline = Instant::now() + SETTLE_WITHIN;
                loop {
                    let reconciled = self.reconcile().await;
                    let ready = self
                        .state
                        .lock()
                        .expect("not poisoned")
                        .ready
                        .values()
                        .any(|ready| ready.chromium_window == window_id);
                    if ready {
                        return Ok(());
                    }
                    if Instant::now() >= deadline {
                        return reconciled.and_then(|()| {
                            bail!("window {window_id} did not become a target in time")
                        });
                    }
                    sleep(Duration::from_millis(50)).await;
                }
            }
            Kind::Closed { window_id } => {
                {
                    let mut state = self.state.lock().expect("not poisoned");
                    state.bindings.remove(&window_id);
                    state
                        .ready
                        .retain(|_, ready| ready.chromium_window != window_id);
                    state.prune_order();
                }
                self.publish();
                Ok(())
            }
        }
    }

    /// The window the compositor tagged `nonce`, once it has content.
    async fn tagged(&self, nonce: &str) -> anyhow::Result<WindowId> {
        let mut windows = self.compositor.windows();
        let found = async {
            loop {
                let window = windows
                    .borrow_and_update()
                    .iter()
                    .find(|window| window.tag.as_deref() == Some(nonce))
                    .map(|window| window.id);
                if let Some(window) = window {
                    return Ok(window);
                }
                windows.changed().await.context("the compositor stopped")?;
            }
        };
        timeout(SETTLE_WITHIN, found)
            .await
            .context("the window the extension opened did not show up")?
    }

    /// Brings the targets in line with the browser's pages: a settled window with exactly
    /// one page is that page's target, and a page that is gone takes its target along.
    async fn reconcile(&self) -> anyhow::Result<()> {
        let _reconciling = self.reconciling.lock().await;
        let browser = self
            .browser
            .borrow()
            .clone()
            .context("the browser is not attached yet")?;

        let pages = pages(&browser).await?;
        let (fresh, placed) = {
            let mut state = self.state.lock().expect("not poisoned");
            let settled = state.settle(&pages);
            state.stray(&pages, Instant::now());
            settled
        };
        for (window, viewport) in placed {
            self.compositor.set_viewport(window, viewport);
        }
        for page in fresh {
            if let Err(err) = focus_page(&browser, &page).await {
                warn!(page, "a page takes no keys until it is clicked: {err:#}");
            }
        }
        self.publish();
        Ok(())
    }

    /// Opens a page in a window of its own, bound here as the extension binds the windows
    /// it opens, and gives the page. The extension claims the window once it sees it, and
    /// leaves the page in it.
    async fn open_window(
        &self,
        url: &str,
        opener: Option<String>,
        like: Option<Like>,
        after: Option<u32>,
    ) -> anyhow::Result<String> {
        let browser = self
            .browser
            .borrow()
            .clone()
            .context("the browser is not attached")?;
        let _turn = timeout(SETTLE_WITHIN, self.windows.lock())
            .await
            .context("another window is still opening")?;
        let _opening = Opening::start(&self.state);
        let nonce = uuid::Uuid::new_v4().to_string();
        let initial = like.as_ref().and_then(Like::window_viewport);
        self.compositor.expect(nonce.clone(), initial).await?;
        let created = browser
            .call(
                "Target.createTarget",
                json!({ "url": url, "newWindow": true }),
            )
            .await;
        let page = match created {
            Ok(created) => created["targetId"].as_str().map(str::to_owned),
            Err(err) => {
                self.compositor.forget(nonce);
                return Err(err.into());
            }
        };
        let Some(page) = page else {
            self.compositor.forget(nonce);
            bail!("the browser named no page");
        };
        let placed = async {
            let window = self.tagged(&nonce).await?;
            let chromium = browser
                .call("Browser.getWindowForTarget", json!({ "targetId": page }))
                .await?;
            let chromium = chromium["windowId"]
                .as_i64()
                .context("the browser named no window")?;
            anyhow::Ok((window, chromium))
        };
        let (window, chromium_window) = match placed.await {
            Ok(placed) => placed,
            Err(err) => {
                self.compositor.forget(nonce);
                let close = json!({ "targetId": page });
                let _ = browser.call("Target.closeTarget", close).await;
                return Err(err);
            }
        };
        let mut state = self.state.lock().expect("not poisoned");
        state.bindings.insert(
            chromium_window,
            Binding {
                tab: UNKNOWN_TAB,
                window,
                settled: true,
                opener,
            },
        );
        if let Some(like) = like {
            state.expected.insert(page.clone(), like);
        }
        if let Some(after) = after {
            state.after.insert(page.clone(), after);
        }
        Ok(page)
    }

    /// Opens a page the extension left in another's window again, in a window of its own,
    /// and closes the one left. What the page had beyond its address stays with the one
    /// closed.
    async fn rescue(&self, stray: Stray) -> anyhow::Result<()> {
        warn!(
            page = %stray.id,
            url = %stray.url,
            "a page has been in another's window for {} s: the session's extension did not give it one of its own, so it opens again in one",
            STRAY_FOR.as_secs()
        );
        // Shown as the page left was to be; otherwise as its opener is.
        let (like, after) = {
            let mut state = self.state.lock().expect("not poisoned");
            (
                state.expected.remove(&stray.id),
                state.after.remove(&stray.id),
            )
        };
        let page = self
            .open_window(&stray.url, stray.opener, like, after)
            .await?;
        self.state
            .lock()
            .expect("not poisoned")
            .replaced
            .insert(stray.id.clone(), page);
        let browser = self
            .browser
            .borrow()
            .clone()
            .context("the browser is not attached")?;
        let close = json!({ "targetId": stray.id });
        browser
            .call("Target.closeTarget", close)
            .await
            .context("the page left was not closed")?;
        Ok(())
    }

    /// Writes the file of kept tabs, whole or not at all.
    fn keep(&self, kept: &Kept) -> anyhow::Result<()> {
        if let Some(directory) = self.kept.parent() {
            std::fs::create_dir_all(directory)?;
        }
        let aside = self.kept.with_extension("json.new");
        std::fs::write(&aside, serde_json::to_vec(kept)?)?;
        std::fs::rename(&aside, &self.kept)?;
        Ok(())
    }

    /// Tells watchers the targets whose windows have content, in the strip's order: a tab
    /// keeps its number and its place when its session is resumed, though the browser brings
    /// the pages back in whatever order they load.
    fn publish(&self) {
        let windows = self.compositor.windows();
        let windows = windows.borrow();
        let mut state = self.state.lock().expect("not poisoned");
        let state = &mut *state;
        let mut ready: Vec<(&String, &Ready)> = state.ready.iter().collect();
        ready.sort_by_key(|(_, ready)| state.position(ready.tab));
        let open: Vec<_> = ready
            .iter()
            .map(|(id, ready)| ready.tab(id, true))
            .chain(state.unbound.iter().map(|(id, ready)| ready.tab(id, false)))
            .collect();
        let targets: Vec<Target> = ready
            .into_iter()
            .filter_map(|(id, ready)| {
                let window = windows.iter().find(|window| window.id == ready.window)?;
                let narrow = ready.narrow();
                let page = narrow.unwrap_or(Viewport {
                    width: window.width,
                    height: window.height,
                    scale: window.scale,
                });
                Some(Target {
                    id: id.clone(),
                    tab: ready.tab,
                    browser_tab: ready.browser_tab,
                    window: ready.window,
                    title: ready.title.clone(),
                    url: ready.url.clone(),
                    width: page.width,
                    height: page.height,
                    scale: page.scale,
                    zoom: narrow.map_or(1.0, window_zoom),
                    window_scale: window.scale,
                    mode: ready.mode,
                    mobile: ready.mobile,
                    loaded_mobile: ready.loaded_mobile,
                    loads: ready.loads,
                    opener: ready.opener.clone(),
                    own: ready.own,
                })
            })
            .collect();
        if !state.frozen {
            // With the tabs that are yet to come back: the session may end before they do.
            let here = targets.iter().map(|target| KeptTab {
                tab: target.tab,
                url: target.url.clone(),
                width: target.width,
                height: target.height,
                scale: target.scale,
                mode: target.mode,
                mobile: target.mobile,
                own: target.own,
            });
            let between = state.kept.tabs.iter().filter(|tab| {
                open.iter().any(|live| live.tab == tab.tab)
                    && !targets.iter().any(|t| t.tab == tab.tab)
            });
            let mut tabs: Vec<KeptTab> = here
                .chain(between.chain(&state.returning).cloned())
                .collect();
            tabs.sort_by_key(|kept| state.position(kept.tab));
            let kept = Kept {
                last: state.last_tab,
                tabs,
                watched: state.watched,
            };
            if kept != state.kept {
                match self.keep(&kept) {
                    Ok(()) => state.kept = kept,
                    Err(err) => warn!("failed to keep the tabs: {err:#}"),
                }
            }
        }
        self.targets.send_if_modified(|published| {
            if *published == targets {
                return false;
            }
            *published = targets;
            true
        });
        self.open.send_if_modified(|published| {
            if *published == open {
                return false;
            }
            self.events.tabs(published, &open);
            *published = open;
            true
        });
    }
}

impl State {
    fn withdraw(&mut self, views: &crate::native::Pages) {
        for (id, ready) in self.ready.extract_if(|id, ready| {
            !views
                .bound
                .iter()
                .any(|page| page.id == *id && page.window == ready.window)
        }) {
            self.unbound.insert(id, ready);
        }
        self.unbound.retain(|id, _| views.contains(id));
    }

    fn settle_native(&mut self, views: &crate::native::Pages) -> Vec<(WindowId, Viewport)> {
        self.withdraw(views);
        self.bindings.clear();
        let mut pages = Vec::new();
        let mut placed = Vec::new();
        for view in &views.bound {
            let window = i64::from(view.window.0);
            if let Some(mut ready) = self.unbound.remove(&view.id) {
                ready.window = view.window;
                ready.chromium_window = window;
                ready.browser_tab = window;
                if let Some(viewport) = ready.asked {
                    placed.push((view.window, ready.place(viewport)));
                }
                self.ready.insert(view.id.clone(), ready);
            }
            self.bindings.insert(
                window,
                Binding {
                    window: view.window,
                    settled: true,
                    tab: window,
                    opener: None,
                },
            );
            pages.push(Page {
                id: view.id.clone(),
                title: view.title.clone(),
                url: view.url.clone(),
                opener: view.opener.clone(),
                window: Some(window),
                aside: false,
            });
        }
        placed.extend(self.settle_pages(&pages, false).1);
        placed
    }

    /// Takes in the browser's pages: a settled window with exactly one page is that page's
    /// target, and a page that is gone takes its target along. Gives the pages that became
    /// targets, and the viewports their windows get where they start with one of their
    /// own: the tabs of the last run that are back, and those that start as on a phone.
    fn settle(&mut self, pages: &[Page]) -> (Vec<String>, Vec<(WindowId, Viewport)>) {
        self.settle_pages(pages, true)
    }

    fn settle_pages(
        &mut self,
        pages: &[Page],
        chromium: bool,
    ) -> (Vec<String>, Vec<(WindowId, Viewport)>) {
        let mut fresh = Vec::new();
        let mut placed = Vec::new();
        let unresolved = pages.iter().any(|page| page.window.is_none());
        for (chromium_window, binding) in &self.bindings {
            if !binding.settled {
                continue;
            }
            let inside: Vec<&Page> = pages
                .iter()
                .filter(|page| page.window == Some(*chromium_window))
                .collect();
            let shows = |page: &Page| {
                self.ready
                    .get(&page.id)
                    .is_some_and(|ready| ready.window == binding.window)
            };
            // A tab a page just opened shares its opener's window, or has no window yet,
            // until the extension moves it to one of its own. The opener is still there,
            // so its target stays instead of going and coming back.
            let shared = inside.len() > 1 && inside.iter().any(|page| shows(page));
            if unresolved || shared {
                continue;
            }
            let [page] = inside[..] else {
                self.ready
                    .retain(|_, ready| ready.chromium_window != *chromium_window);
                continue;
            };
            if shows(page) {
                continue;
            }
            // A page between two documents has no address for a moment, and a tab of the
            // last run is known by its address: it is a target once it has one again.
            if page.url.is_empty() && !self.returning.is_empty() {
                continue;
            }
            info!(page = %page.id, window = binding.window.0, "target ready");
            fresh.push(page.id.clone());
            let back = self
                .returning
                .iter()
                .position(|kept| kept.url == page.url)
                .map(|at| self.returning.remove(at));
            let expected = self.expected.remove(&page.id);
            let place_after = self.after.remove(&page.id);
            // A tab a page opened is shown as its opener is, and has its size where that
            // is a phone's or its own.
            let opened_by = page.opener.clone().or_else(|| binding.opener.clone());
            let opener_ready = opened_by.as_ref().and_then(|opener| self.ready.get(opener));
            let opener = opener_ready.map(Ready::like);
            let opener_tab = opener_ready.map(|ready| ready.tab);
            let (tab, like, after) = match back {
                Some(back) => {
                    let like = Like {
                        mode: back.mode,
                        mobile: back.mobile,
                        viewport: Some(Viewport {
                            width: back.width,
                            height: back.height,
                            scale: back.scale,
                        }),
                        own: back.own,
                    };
                    (back.tab, like, None)
                }
                None => {
                    self.last_tab += 1;
                    let like = expected.or(opener).unwrap_or(Like {
                        mode: Mode::Auto,
                        mobile: false,
                        viewport: None,
                        own: false,
                    });
                    (self.last_tab, like, place_after.or(opener_tab))
                }
            };
            Self::place_in(&mut self.order, tab, after);
            let mut ready = Ready {
                chromium,
                chromium_window: *chromium_window,
                window: binding.window,
                title: String::new(),
                url: String::new(),
                tab,
                browser_tab: binding.tab,
                opener: opened_by,
                mode: like.mode,
                mobile: like.mobile,
                loaded_mobile: like.mobile,
                asked: None,
                desktop: None,
                loads: 0,
                own: like.own,
            };
            let viewport = like.viewport.or(like.mobile.then_some(PHONE));
            if let Some(viewport) = viewport {
                placed.push((binding.window, ready.place(viewport)));
            }
            self.ready.insert(page.id.clone(), ready);
        }
        self.ready.retain(|id, ready| {
            let Some(page) = pages.iter().find(|page| page.id == *id) else {
                info!(page = %id, "target closed");
                return false;
            };
            ready.title.clone_from(&page.title);
            // A page that loads has no address until its document comes. The tab keeps
            // the one it had: it is what the tab is known by when the session runs again,
            // and the session may be suspended at any moment.
            if !page.url.is_empty() {
                ready.url.clone_from(&page.url);
            }
            true
        });
        // A page that is gone before it was a target is expected no longer.
        self.expected
            .retain(|id, _| pages.iter().any(|page| page.id == *id));
        self.after
            .retain(|id, _| pages.iter().any(|page| page.id == *id));
        self.prune_order();
        (fresh, placed)
    }
}

impl State {
    /// Follows the pages that are in a window and are not targets, and makes those that
    /// have been so for `STRAY_FOR` due to open again in windows of their own. A page with
    /// no window is left alone: the session's own hidden pages have none, and a tab gets
    /// one as it opens. So is one between two documents, which has no address to open.
    fn stray(&mut self, pages: &[Page], now: Instant) {
        if self.frozen {
            self.strays.clear();
            return;
        }
        let strays: Vec<&Page> = pages
            .iter()
            .filter(|page| page.window.is_some() && !page.aside && !page.url.is_empty())
            .filter(|page| !self.ready.contains_key(&page.id))
            .collect();
        self.strays
            .retain(|id, _| strays.iter().any(|page| page.id == *id));
        for page in strays {
            let since = *self.strays.entry(page.id.clone()).or_insert(now);
            if now.duration_since(since) >= STRAY_FOR {
                self.strays.remove(&page.id);
                self.due.push(Stray {
                    id: page.id.clone(),
                    url: page.url.clone(),
                    opener: page.opener.clone(),
                });
            }
        }
    }
}

/// The browser's pages that are tabs, each with Chromium's id of its window.
async fn pages(browser: &cdp::Client) -> Result<Vec<Page>, cdp::Error> {
    let mut pages = Vec::new();
    let listed = browser.call("Target.getTargets", json!({})).await?;
    for info in listed["targetInfos"].as_array().into_iter().flatten() {
        let (Some(id), Some(url)) = (info["targetId"].as_str(), info["url"].as_str()) else {
            continue;
        };
        // The session's extension has pages of its own, which are nobody's tabs.
        let own = url.starts_with("chrome-extension://");
        if info["type"] != "page" || own || url.starts_with("devtools://") {
            continue;
        }
        let window = browser.call("Browser.getWindowForTarget", json!({ "targetId": id }));
        let window = match window.await {
            Ok(window) => window["windowId"].as_i64(),
            // A page that has no window yet, or is gone since it was listed.
            Err(cdp::Error::Refused(_) | cdp::Error::Detached) => None,
            Err(err @ cdp::Error::Gone) => return Err(err),
        };
        pages.push(Page {
            id: id.to_owned(),
            title: info["title"].as_str().unwrap_or_default().to_owned(),
            url: url.to_owned(),
            window,
            opener: info["openerId"].as_str().map(str::to_owned),
            aside: info["subtype"]
                .as_str()
                .is_some_and(|subtype| !subtype.is_empty()),
        });
    }
    Ok(pages)
}

/// Puts the browser's own focus on the page. The extension opens a page's window without
/// focus, and there the browser would give keys from the keyboard to nothing, until a click
/// landed on the page.
async fn focus_page(browser: &cdp::Client, page: &str) -> anyhow::Result<()> {
    let attached = browser
        .call(
            "Target.attachToTarget",
            json!({ "targetId": page, "flatten": true }),
        )
        .await?;
    let session = attached["sessionId"]
        .as_str()
        .context("the browser attached no session")?;
    let focused = browser
        .call_in(Some(session), "Page.bringToFront", json!({}))
        .await;
    browser
        .call("Target.detachFromTarget", json!({ "sessionId": session }))
        .await?;
    focused?;
    Ok(())
}

struct Page {
    id: String,
    title: String,
    url: String,
    window: Option<i64>,
    opener: Option<String>,
    /// A page that is not a tab's own yet, such as one being prerendered.
    aside: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = "https://example.test/";

    fn page(id: &str, url: &str) -> Page {
        Page {
            id: id.to_owned(),
            title: String::new(),
            url: url.to_owned(),
            window: Some(1),
            opener: None,
            aside: false,
        }
    }

    /// A state whose one Chromium window is settled and shows nothing yet.
    fn settled(returning: Vec<KeptTab>) -> State {
        let mut state = State {
            returning,
            ..State::default()
        };
        state.bindings.insert(
            1,
            Binding {
                tab: 7,
                window: WindowId(3),
                settled: true,
                opener: None,
            },
        );
        state
    }

    fn kept(tab: u32) -> KeptTab {
        KeptTab {
            tab,
            url: PAGE.to_owned(),
            width: 412,
            height: 915,
            scale: 2.625,
            mode: Mode::Mobile,
            mobile: true,
            own: false,
        }
    }

    #[test]
    fn a_native_tab_follows_its_context_not_its_window_or_url() {
        let view = |id: &str, window| crate::native::Page {
            id: id.into(),
            window: WindowId(window),
            title: String::new(),
            url: PAGE.into(),
            opener: None,
            history: Default::default(),
        };
        let mut state = State::default();
        let mut views = crate::native::Pages::default();
        views.bound.push(view("a", 1));
        state.settle_native(&views);
        let original = state.ready.get_mut("a").unwrap();
        original.own = true;
        original.place(PHONE);
        views.bound.clear();
        views.unbound.insert("a".into());
        state.settle_native(&views);
        assert!(state.ready.is_empty());
        assert_eq!(state.order, [1]);
        views.bound.push(view("b", 1));
        state.settle_native(&views);
        assert_eq!(state.ready["b"].tab, 2);
        assert!(!state.ready["b"].own);
        views.unbound.clear();
        views.bound.push(view("a", 2));
        assert_eq!(state.settle_native(&views), [(WindowId(2), PHONE)]);
        assert_eq!(state.ready["a"].tab, 1);
        assert!(state.ready["a"].own);
        assert_eq!(state.order, [1, 2]);
        views.bound.pop();
        state.settle_native(&views);
        assert!(state.unbound.is_empty());
        assert_eq!(state.order, [2]);
    }

    #[test]
    fn a_tab_keeps_its_address_while_its_page_loads_again() {
        let mut state = settled(Vec::new());
        state.settle(&[page("a", PAGE)]);
        state.settle(&[page("a", "")]);
        assert_eq!(state.ready["a"].url, PAGE);
        state.settle(&[page("a", "https://example.test/next")]);
        assert_eq!(state.ready["a"].url, "https://example.test/next");
    }

    #[test]
    fn a_tab_of_the_last_run_is_known_once_its_page_has_an_address() {
        let mut state = settled(vec![kept(2)]);
        state.last_tab = 3;
        state.settle(&[page("a", "")]);
        assert!(state.ready.is_empty());
        state.settle(&[page("a", PAGE)]);
        let ready = &state.ready["a"];
        assert_eq!(
            (ready.tab, ready.mode, ready.mobile),
            (2, Mode::Mobile, true)
        );
        assert!(state.returning.is_empty());
    }

    #[test]
    fn a_page_without_an_address_is_a_target_when_no_tab_is_to_come_back() {
        let mut state = settled(Vec::new());
        state.settle(&[page("a", "")]);
        assert_eq!(state.ready["a"].tab, 1);
    }
}
