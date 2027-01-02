//! Per-session control group abstraction (systemd scopes or direct cgroups v2).

use std::{fs, io, path::Path, time::Duration};

use tokio::process::Command;

use crate::{cgroups::Cgroups, limits::Limits, scopes::Scopes};

#[derive(Debug, Clone, Copy, Default)]
pub struct Usage {
    pub memory: u64,
    pub memory_peak: u64,
    pub cpu: Duration,
    pub tasks: u64,
    pub oom_kills: u64,
}

impl Usage {
    pub fn of(group: &Path) -> Option<Self> {
        let number = |file: &str| -> Option<u64> {
            fs::read_to_string(group.join(file))
                .ok()?
                .trim()
                .parse()
                .ok()
        };
        let keyed = |file: &str, key: &str| -> Option<u64> {
            let content = fs::read_to_string(group.join(file)).ok()?;
            content.lines().find_map(|line| {
                let (name, value) = line.split_once(' ')?;
                (name == key).then(|| value.trim().parse().ok())?
            })
        };
        Some(Self {
            memory: number("memory.current")?,
            memory_peak: number("memory.peak").unwrap_or_default(),
            cpu: Duration::from_micros(keyed("cpu.stat", "usage_usec").unwrap_or_default()),
            tasks: number("pids.current").unwrap_or_default(),
            oom_kills: keyed("memory.events", "oom_kill").unwrap_or_default(),
        })
    }
}

pub enum Groups {
    Scopes(Scopes),
    Cgroups(Cgroups),
}

impl Groups {
    pub fn start(&self, id: &str, limits: &Limits, program: &Path) -> io::Result<Command> {
        match self {
            Self::Scopes(scopes) => Ok(scopes.start(id, limits, program)),
            Self::Cgroups(cgroups) => cgroups.start(id, limits, program),
        }
    }

    pub fn usage(&self, id: &str, pid: u32) -> Option<Usage> {
        match self {
            Self::Scopes(scopes) => scopes.usage(id, pid),
            Self::Cgroups(cgroups) => cgroups.usage(id),
        }
    }

    pub async fn sessions(&self) -> Vec<String> {
        match self {
            Self::Scopes(scopes) => scopes.sessions().await,
            Self::Cgroups(cgroups) => cgroups.sessions(),
        }
    }

    pub async fn close(&self, id: &str) {
        match self {
            Self::Scopes(scopes) => scopes.close(id).await,
            Self::Cgroups(cgroups) => cgroups.close(id).await,
        }
    }

    /// Cleans up after a clean runner exit; systemd removes empty scopes automatically,
    /// whereas direct cgroup directories must be deleted.
    pub async fn ended(&self, id: &str) {
        match self {
            Self::Scopes(_) => {}
            Self::Cgroups(cgroups) => cgroups.close(id).await,
        }
    }
}
