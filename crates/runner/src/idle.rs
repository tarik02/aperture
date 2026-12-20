//! Tabs that close once they sat unused for long enough: those the session's automation
//! opens, unless it asks otherwise, and any that someone gives a time.
//!
//! A tab's clock runs while nobody looks after it: it stands while a person watches the
//! tab or holds it, and while the session is suspended. Whatever is done in the tab sets
//! it back: the automation's calls, those that only read included, and a person's input.
//! What the page does by itself is nothing done in it, or a page that polls would never
//! close.

use std::{
    collections::{BTreeMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use aperture_runner::TabClose;
use serde::{Deserialize, Serialize};
use tokio::{
    sync::{Notify, watch},
    time::{Instant, sleep},
};
use tracing::{info, warn};

use crate::{pages::Pages, presence::Present, targets::Target};

/// How often the clocks are looked at, when nothing else wakes them.
const TICK: Duration = Duration::from_secs(1);
/// How long the browser has to bring back the tabs of the session's last run: a tab that
/// had a clock and is not back by then is gone.
const RETURN_WITHIN: Duration = Duration::from_secs(30);
/// Clocks set back by less than this are not told again: whoever is told of them shows
/// seconds.
const TOLD_WITHIN: Duration = Duration::from_secs(1);
/// How many of the tabs that closed by themselves are remembered, for whoever asks for one.
const CLOSED_KEPT: usize = 32;
/// The file in the profile that names the pages of the tabs that had clocks when the
/// session last stopped, which a snapshot takes along: a session made from it closes them.
const MARKED: &str = "aperture-idle-tabs.json";

/// The time a tab's opener asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ask {
    /// The session's own.
    Default,
    After(Duration),
    Never,
}

/// A tab's clock, as those who show it are told of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Countdown {
    /// How long the tab may sit unused.
    pub after: Duration,
    /// When the tab closes, while its clock runs.
    pub closes_at: Option<Instant>,
    /// What is left of its time, while its clock stands.
    pub left: Duration,
}

impl Countdown {
    /// What is left of its time now.
    pub fn left_at(&self, now: Instant) -> Duration {
        match self.closes_at {
            Some(closes_at) => closes_at.saturating_duration_since(now),
            None => self.left,
        }
    }

    fn near(&self, other: &Self) -> bool {
        let apart = |one: Instant, other: Instant| {
            one.max(other).duration_since(one.min(other)) < TOLD_WITHIN
        };
        self.after == other.after
            && self.left == other.left
            && match (self.closes_at, other.closes_at) {
                (Some(one), Some(other)) => apart(one, other),
                (None, None) => true,
                _ => false,
            }
    }
}

/// A tab that closed by itself.
#[derive(Debug, Clone)]
pub struct Closed {
    pub tab: u32,
    pub url: String,
    pub title: String,
    /// How long it sat unused.
    pub after: Duration,
}

struct Timer {
    after: Duration,
    /// How long it sat unused before its clock last stood, or before `since`.
    idle: Duration,
    /// Since when its clock runs.
    since: Option<Instant>,
    /// The tab was there in this run of the session.
    seen: bool,
}

impl Timer {
    fn new(after: Duration) -> Self {
        Self {
            after,
            idle: Duration::ZERO,
            since: None,
            seen: false,
        }
    }

    fn idle_at(&self, now: Instant) -> Duration {
        self.idle + self.since.map_or(Duration::ZERO, |since| now - since)
    }

    fn countdown(&self) -> Countdown {
        let left = self.after.saturating_sub(self.idle);
        Countdown {
            after: self.after,
            closes_at: self.since.map(|since| since + left),
            left,
        }
    }
}

/// What is kept of the clocks from one run of the session to the next.
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    timers: Vec<KeptTimer>,
}

#[derive(Serialize, Deserialize)]
struct KeptTimer {
    tab: u32,
    after_ms: u64,
    idle_ms: u64,
}

/// The pages of the tabs that had clocks.
#[derive(Default, Serialize, Deserialize)]
struct Marked {
    urls: Vec<String>,
}

struct State {
    timers: BTreeMap<u32, Timer>,
    closed: VecDeque<Closed>,
    /// The targets there were when the clocks were last looked at.
    known: HashSet<String>,
    /// The pages of a snapshot's tabs that had clocks, which are closed as they come back.
    stale: Vec<String>,
    started: Instant,
    /// The pages of the tabs that had clocks when the session stopped, for the profile.
    marked: Option<Marked>,
    /// The clocks are kept as they are: the session is ending.
    frozen: bool,
}

struct Inner {
    state: Mutex<State>,
    limits: watch::Sender<TabClose>,
    told: watch::Sender<BTreeMap<u32, Countdown>>,
    wake: Notify,
    kept: PathBuf,
    profile: PathBuf,
}

/// The tabs' clocks.
#[derive(Clone)]
pub struct IdleTabs(Arc<Inner>);

impl IdleTabs {
    /// The clocks the session's last run kept in `state_dir`. A session that kept none is
    /// a new one, made from the profile in `profile` and `lowers`, whose tabs that had
    /// clocks are closed as the browser brings them back.
    pub fn restore(state_dir: &Path, profile: &Path, lowers: &[PathBuf], limits: TabClose) -> Self {
        let kept = state_dir.join("idle-tabs.json");
        let (timers, stale) = match std::fs::read(&kept) {
            Ok(written) => {
                let kept: Kept = serde_json::from_slice(&written).unwrap_or_else(|err| {
                    warn!(%err, "the tabs' clocks are not read");
                    Kept::default()
                });
                let timers = kept
                    .timers
                    .into_iter()
                    .map(|kept| {
                        let timer = Timer {
                            idle: Duration::from_millis(kept.idle_ms),
                            ..Timer::new(Duration::from_millis(kept.after_ms))
                        };
                        (kept.tab, timer)
                    })
                    .collect();
                (timers, Vec::new())
            }
            Err(err) => {
                if err.kind() != std::io::ErrorKind::NotFound {
                    warn!(%err, "the tabs' clocks are not read");
                }
                let marked = std::iter::once(profile)
                    .chain(lowers.iter().rev().map(PathBuf::as_path))
                    .find_map(|dir| std::fs::read(dir.join(MARKED)).ok())
                    .and_then(|written| serde_json::from_slice::<Marked>(&written).ok())
                    .unwrap_or_default();
                (BTreeMap::new(), marked.urls)
            }
        };
        Self(Arc::new(Inner {
            state: Mutex::new(State {
                timers,
                closed: VecDeque::new(),
                known: HashSet::new(),
                stale,
                started: Instant::now(),
                marked: None,
                frozen: false,
            }),
            limits: watch::Sender::new(limits),
            told: watch::Sender::new(BTreeMap::new()),
            wake: Notify::new(),
            kept,
            profile: profile.to_owned(),
        }))
    }

    pub fn limits(&self) -> TabClose {
        *self.0.limits.borrow()
    }

    /// The session's limits from now on, for the tabs opened from then on and the times
    /// asked for from then on.
    pub fn set_limits(&self, limits: TabClose) {
        self.0.limits.send_replace(limits);
    }

    /// The tabs' clocks by their numbers, as they are and whenever they change.
    pub fn countdowns(&self) -> watch::Receiver<BTreeMap<u32, Countdown>> {
        self.0.told.subscribe()
    }

    pub fn of(&self, tab: u32) -> Option<Countdown> {
        self.0.told.borrow().get(&tab).copied()
    }

    /// How long `tab` may sit unused; none for a tab that stays open.
    pub fn after(&self, tab: u32) -> Option<Duration> {
        let state = self.0.state.lock().expect("not poisoned");
        state.timers.get(&tab).map(|timer| timer.after)
    }

    /// Gives `tab` `after` to sit unused, from now; no time to, without. A person or the
    /// session's routes ask for it, and are given what they ask for.
    pub fn set(&self, tab: u32, after: Option<Duration>) {
        {
            let mut state = self.0.state.lock().expect("not poisoned");
            match after {
                Some(after) => {
                    let seen = state.timers.get(&tab).is_some_and(|timer| timer.seen);
                    state.timers.insert(
                        tab,
                        Timer {
                            seen,
                            ..Timer::new(after)
                        },
                    );
                }
                None => {
                    state.timers.remove(&tab);
                }
            }
            self.keep(&state);
        }
        self.0.wake.notify_one();
    }

    /// Gives `tab` the time the automation asks for, as far as the session lets it ask.
    /// Tells why it was given less, where it was.
    pub fn ask(&self, tab: u32, ask: Ask) -> Option<String> {
        let limits = self.limits();
        let most = limits.most_ms.map(Duration::from_millis);
        let (after, note) = match (ask, most) {
            // The session's own time is held to its limit as well, without a word: the
            // automation asked for nothing.
            (Ask::Default, most) => {
                let after = limits.after_ms.map(Duration::from_millis);
                let after = match (after, most) {
                    (Some(after), Some(most)) => Some(after.min(most)),
                    (None, most) => most,
                    (after, None) => after,
                };
                (after, None)
            }
            (Ask::After(after), Some(most)) if after > most => (
                Some(most),
                Some(format!(
                    "tab {tab} closes after {} unused, the longest this session allows, not \
                     after the {} asked for",
                    spoken(most),
                    spoken(after)
                )),
            ),
            (Ask::After(after), _) => (Some(after), None),
            (Ask::Never, Some(most)) => (
                Some(most),
                Some(format!(
                    "tab {tab} closes after {} unused, the longest this session allows: it \
                     may not stay open for good",
                    spoken(most)
                )),
            ),
            (Ask::Never, None) => (None, None),
        };
        self.set(tab, after);
        note
    }

    /// Something was done in `tab`: its clock starts again.
    pub fn used(&self, tab: u32) {
        {
            let mut state = self.0.state.lock().expect("not poisoned");
            let Some(timer) = state.timers.get_mut(&tab) else {
                return;
            };
            timer.idle = Duration::ZERO;
            if timer.since.is_some() {
                timer.since = Some(Instant::now());
            }
        }
        self.0.wake.notify_one();
    }

    /// `tab`, where it closed by itself.
    pub fn closed(&self, tab: u32) -> Option<Closed> {
        let state = self.0.state.lock().expect("not poisoned");
        state
            .closed
            .iter()
            .rev()
            .find(|closed| closed.tab == tab)
            .cloned()
    }

    /// The tabs that closed by themselves lately, the latest last.
    pub fn recently_closed(&self) -> Vec<Closed> {
        let state = self.0.state.lock().expect("not poisoned");
        state.closed.iter().cloned().collect()
    }

    /// Keeps the clocks as they are now, for the session's next run: the session is
    /// ending. The pages of the tabs that have them are named in the profile once the
    /// browser closed, with `mark`.
    pub fn freeze(&self, targets: &[Target]) {
        let mut state = self.0.state.lock().expect("not poisoned");
        let now = Instant::now();
        for timer in state.timers.values_mut() {
            timer.idle = timer.idle_at(now);
            timer.since = None;
        }
        let urls = targets
            .iter()
            .filter(|target| state.timers.contains_key(&target.tab))
            .map(|target| target.url.clone())
            .collect();
        state.marked = Some(Marked { urls });
        self.keep(&state);
        state.frozen = true;
    }

    /// Names the pages of the tabs that had clocks in the profile, once the browser no
    /// longer writes it, so a snapshot of it says which they were.
    pub fn mark(&self) {
        let marked = self
            .0
            .state
            .lock()
            .expect("not poisoned")
            .marked
            .take()
            .unwrap_or_default();
        let path = self.0.profile.join(MARKED);
        let written = if marked.urls.is_empty() {
            match std::fs::remove_file(&path) {
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
                removed => removed,
            }
        } else {
            serde_json::to_vec(&marked)
                .map_err(std::io::Error::other)
                .and_then(|written| std::fs::write(&path, written))
        };
        if let Err(err) = written {
            warn!(%err, "the profile does not say which tabs close by themselves");
        }
    }

    fn keep(&self, state: &State) {
        if state.frozen {
            return;
        }
        let now = Instant::now();
        let kept = Kept {
            timers: state
                .timers
                .iter()
                .map(|(tab, timer)| KeptTimer {
                    tab: *tab,
                    after_ms: timer.after.as_millis() as u64,
                    idle_ms: timer.idle_at(now).as_millis() as u64,
                })
                .collect(),
        };
        let aside = self.0.kept.with_extension("json.new");
        let written = serde_json::to_vec(&kept)
            .map_err(std::io::Error::other)
            .and_then(|kept| std::fs::write(&aside, kept))
            .and_then(|()| std::fs::rename(&aside, &self.0.kept));
        if let Err(err) = written {
            warn!(%err, "the tabs' clocks are not kept for the session's next run");
        }
    }

    /// Runs the clocks and closes the tabs whose time is up, for as long as the session's
    /// targets are followed.
    pub fn run(
        &self,
        mut targets: watch::Receiver<Vec<Target>>,
        mut present: watch::Receiver<Present>,
        pages: Pages,
    ) {
        let idle = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    () = sleep(TICK) => {}
                    () = idle.0.wake.notified() => {}
                    changed = targets.changed() => if changed.is_err() { return },
                    changed = present.changed() => if changed.is_err() { return },
                }
                let shown = targets.borrow_and_update().clone();
                let present = present.borrow_and_update().clone();
                for target in idle.settle(&shown, &present, Instant::now()) {
                    if let Err(err) = pages.close(&target).await {
                        warn!(%target, "a tab whose time is up did not close: {err:#}");
                    }
                }
            }
        });
    }

    /// Runs the clocks of the tabs nobody looks after and stops those of the others. Gives
    /// the targets to close.
    fn settle(&self, targets: &[Target], present: &Present, now: Instant) -> Vec<String> {
        let mut state = self.0.state.lock().expect("not poisoned");
        if state.frozen {
            return Vec::new();
        }
        let mut due = Vec::new();
        let returning = now - state.started < RETURN_WITHIN;
        if !returning {
            state.stale.clear();
        }
        let mut changed = false;
        for target in targets {
            if !state.known.insert(target.id.clone()) {
                continue;
            }
            if let Some(at) = state.stale.iter().position(|url| *url == target.url) {
                state.stale.remove(at);
                info!(
                    tab = target.tab,
                    "a tab that was to close by itself came with a snapshot; closing it"
                );
                due.push(target.id.clone());
                continue;
            }
            // A page a tab with a clock opens gets one of the same time.
            let opener = target
                .opener
                .as_ref()
                .and_then(|opener| targets.iter().find(|one| one.id == *opener));
            if let Some(opener) = opener
                && !state.timers.contains_key(&target.tab)
                && let Some(after) = state.timers.get(&opener.tab).map(|timer| timer.after)
            {
                state.timers.insert(target.tab, Timer::new(after));
                changed = true;
            }
        }
        state
            .known
            .retain(|id| targets.iter().any(|target| target.id == *id));

        let started = state.started;
        let State { timers, closed, .. } = &mut *state;
        timers.retain(|tab, timer| {
            let target = targets.iter().find(|target| target.tab == *tab);
            let Some(target) = target else {
                // Closed by someone, or not brought back.
                let gone = timer.seen || now - started >= RETURN_WITHIN;
                changed |= gone;
                return !gone;
            };
            timer.seen = true;
            let looked_after = present.members.iter().any(|member| {
                let holds = present
                    .leases
                    .iter()
                    .any(|lease| lease.tab == *tab && lease.holder == member.id);
                !member.agent && (member.tab == Some(*tab) || holds)
            });
            match (looked_after, timer.since) {
                (true, Some(since)) => {
                    timer.idle += now - since;
                    timer.since = None;
                }
                (false, None) => timer.since = Some(now),
                _ => {}
            }
            if timer.since.is_some() && timer.idle_at(now) >= timer.after {
                info!(tab, after = ?timer.after, "a tab sat unused for its time; closing it");
                closed.push_back(Closed {
                    tab: *tab,
                    url: target.url.clone(),
                    title: target.title.clone(),
                    after: timer.after,
                });
                if closed.len() > CLOSED_KEPT {
                    closed.pop_front();
                }
                due.push(target.id.clone());
                changed = true;
                return false;
            }
            true
        });
        if changed {
            self.keep(&state);
        }
        let told: BTreeMap<u32, Countdown> = state
            .timers
            .iter()
            .filter(|(_, timer)| timer.seen)
            .map(|(tab, timer)| (*tab, timer.countdown()))
            .collect();
        self.0.told.send_if_modified(|now| {
            let same = now.len() == told.len()
                && now
                    .iter()
                    .zip(&told)
                    .all(|((one, now), (other, told))| one == other && now.near(told));
            if !same {
                *now = told;
            }
            !same
        });
        due
    }
}

/// A time as a person says it: in hours, minutes or seconds, whichever it is whole in.
pub fn spoken(time: Duration) -> String {
    let seconds = time.as_secs();
    let (count, unit) = if seconds > 0 && seconds.is_multiple_of(3600) {
        (seconds / 3600, "hour")
    } else if seconds > 0 && seconds.is_multiple_of(60) {
        (seconds / 60, "minute")
    } else {
        (seconds, "second")
    };
    if count == 1 {
        format!("1 {unit}")
    } else {
        format!("{count} {unit}s")
    }
}
