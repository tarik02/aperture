//! Keep change notices, never page text, URLs, filenames or identities. Replay
//! must not give away anything a later redaction or a ticket would withhold.

use crate::{presence::Lease, targets::Target};
use chrono::{DateTime, Utc};
use std::collections::VecDeque;
use tokio::sync::watch;
use uuid::Uuid;

const CAPACITY: usize = 512;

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

#[derive(Clone, Copy)]
pub struct Event {
    pub timestamp: DateTime<Utc>,
    pub id: Uuid,
    pub kind: &'static str,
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

    fn push(&mut self, kind: &'static str, tab: impl Into<Option<u32>>) {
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
        self.record(|log| log.push("download.completed", None));
    }

    pub fn tabs(&self, old: &[Target], new: &[Target]) {
        self.record(|log| {
            for previous in old {
                if !new.iter().any(|target| target.tab == previous.tab) {
                    log.push("tab.closed", previous.tab);
                }
            }
            for target in new {
                let Some(previous) = old.iter().find(|t| t.tab == target.tab) else {
                    log.push("tab.opened", target.tab);
                    continue;
                };
                if previous.url != target.url {
                    log.push("tab.navigated", target.tab);
                }
                if previous.title != target.title {
                    log.push("tab.title_changed", target.tab);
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
                    log.push("lease.released", lease.tab);
                }
            }
            for lease in new {
                if !held(old, lease) {
                    log.push("lease.acquired", lease.tab);
                }
            }
        });
    }
}
