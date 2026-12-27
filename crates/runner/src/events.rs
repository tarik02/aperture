//! Keep change notices, never page text, URLs, filenames or identities. Replay
//! must not give away anything a later redaction or a ticket would withhold.

use crate::{presence::Lease, targets::Target};
use chrono::{DateTime, Utc};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, path::PathBuf, time::Duration};
use tokio::sync::watch;
use tracing::warn;
use uuid::Uuid;

const CAPACITY: usize = 512;
/// A page that changes its title all the time writes the head no more often than this.
const HEAD_EVERY: Duration = Duration::from_millis(250);

#[derive(Clone)]
pub struct Events(watch::Sender<Log>);

pub struct Log {
    /// A cursor immediately before the first retained event is still valid.
    before: Uuid,
    entries: VecDeque<Event>,
}

impl Default for Events {
    fn default() -> Self {
        Self(watch::Sender::new(Log {
            before: Uuid::new_v4(),
            entries: VecDeque::new(),
        }))
    }
}

// Publication, filters and the MCP descriptor use the same wire names.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum Kind {
    #[serde(rename = "tab.opened")]
    TabOpened,
    #[serde(rename = "tab.closed")]
    TabClosed,
    #[serde(rename = "tab.navigated")]
    TabNavigated,
    #[serde(rename = "tab.title_changed")]
    TabTitleChanged,
    #[serde(rename = "lease.acquired")]
    LeaseAcquired,
    #[serde(rename = "lease.released")]
    LeaseReleased,
    #[serde(rename = "download.completed")]
    DownloadCompleted,
}

#[derive(Clone, Copy)]
pub struct Event {
    pub timestamp: DateTime<Utc>,
    pub id: Uuid,
    pub kind: Kind,
    pub tab: Option<u32>,
}

pub struct Batch {
    pub cursor: Uuid,
    pub events: VecDeque<Event>,
    pub reset: bool,
}

impl Log {
    fn head(&self) -> Uuid {
        self.entries.back().map_or(self.before, |event| event.id)
    }

    fn push(&mut self, kind: Kind, tab: impl Into<Option<u32>>) {
        if self.entries.len() == CAPACITY {
            self.before = self.entries.pop_front().unwrap().id;
        }
        self.entries.push_back(Event {
            timestamp: Utc::now(),
            id: Uuid::new_v4(),
            kind,
            tab: tab.into(),
        });
    }

    /// Start at the head on first contact or after a gap (including a restart).
    pub fn since(&self, cursor: Option<Uuid>) -> Batch {
        let start = match cursor {
            None => Some(self.entries.len()),
            Some(id) if id == self.before => Some(0),
            Some(id) => self
                .entries
                .iter()
                .rposition(|event| event.id == id)
                .map(|i| i + 1),
        };
        Batch {
            cursor: self.head(),
            events: self
                .entries
                .range(start.unwrap_or(self.entries.len())..)
                .copied()
                .collect(),
            reset: start.is_none(),
        }
    }
}

/// Keeps where the log stands in the runtime directory. The executor reads it there, so
/// that whoever delivers events elsewhere knows when to ask for them, and holds no stream.
pub async fn keep_head(mut log: watch::Receiver<Log>, runtime_dir: PathBuf) {
    loop {
        let head = log.borrow_and_update().head().to_string();
        if let Err(err) = aperture_runner::write_events_head(&runtime_dir, &head) {
            warn!("the newest event is not told to the executor: {err}");
        }
        tokio::time::sleep(HEAD_EVERY).await;
        if log.changed().await.is_err() {
            return;
        }
    }
}

impl Events {
    pub fn subscribe(&self) -> watch::Receiver<Log> {
        self.0.subscribe()
    }

    // Wakeups may coalesce; the log records every change at publication.
    fn record(&self, publish: impl FnOnce(&mut Log)) {
        self.0.send_if_modified(|log| {
            let before = log.head();
            publish(log);
            log.head() != before
        });
    }

    /// Chromium reports download completion for the whole browser, not a tab.
    pub fn downloaded(&self) {
        self.record(|log| log.push(Kind::DownloadCompleted, None));
    }

    pub fn tabs(&self, old: &[Target], new: &[Target]) {
        self.record(|log| {
            for previous in old {
                if !new.iter().any(|target| target.tab == previous.tab) {
                    log.push(Kind::TabClosed, previous.tab);
                }
            }
            for target in new {
                let Some(previous) = old.iter().find(|t| t.tab == target.tab) else {
                    log.push(Kind::TabOpened, target.tab);
                    continue;
                };
                if previous.url != target.url {
                    log.push(Kind::TabNavigated, target.tab);
                }
                if previous.title != target.title {
                    log.push(Kind::TabTitleChanged, target.tab);
                }
            }
        });
    }

    pub fn leases(&self, old: &[Lease], new: &[Lease]) {
        self.record(|log| {
            let held = |leases: &[Lease], lease: &Lease| {
                leases
                    .iter()
                    .any(|l| l.tab == lease.tab && l.holder == lease.holder)
            };
            for lease in old {
                if !held(new, lease) {
                    log.push(Kind::LeaseReleased, lease.tab);
                }
            }
            for lease in new {
                if !held(old, lease) {
                    log.push(Kind::LeaseAcquired, lease.tab);
                }
            }
        });
    }
}
