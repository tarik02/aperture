//! What each session runs in: a control group of its own, which holds the session to its
//! limits, counts what it uses, and takes with it whatever it leaves running.

use std::{fs, io, path::Path, time::Duration};

use tokio::process::Command;

use crate::{cgroups::Cgroups, limits::Limits, scopes::Scopes};

/// What a session uses.
#[derive(Debug, Clone, Copy, Default)]
pub struct Usage {
    pub memory: u64,
    pub memory_peak: u64,
    pub cpu: Duration,
    pub tasks: u64,
    /// Processes of the session the kernel killed because the session was out of memory.
    pub oom_kills: u64,
}

impl Usage {
    /// What the control group at this path counted.
    pub fn of(group: &Path) -> Option<Self> {
        let number = |file: &str| -> Option<u64> {
            fs::read_to_string(group.join(file))
                .ok()?
                .trim()
                .parse()
                .ok()
        };
        // A line `<key> <number>` of a file of them.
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

/// Who makes the groups.
pub enum Groups {
    /// systemd, as scopes.
    Scopes(Scopes),
    /// The executor, below a group that is delegated to its user.
    Cgroups(Cgroups),
}

impl Groups {
    /// The command that starts `program` in the session's group, with its limits. The
    /// command's process is the program's own.
    pub fn start(&self, id: &str, limits: &Limits, program: &Path) -> io::Result<Command> {
        match self {
            Self::Scopes(scopes) => Ok(scopes.start(id, limits, program)),
            Self::Cgroups(cgroups) => cgroups.start(id, limits, program),
        }
    }

    /// What the session uses, whose runner has this pid.
    pub fn usage(&self, id: &str, pid: u32) -> Option<Usage> {
        match self {
            Self::Scopes(scopes) => scopes.usage(id, pid),
            Self::Cgroups(cgroups) => cgroups.usage(id),
        }
    }

    /// The sessions that have a group, whatever runs in it.
    pub async fn sessions(&self) -> Vec<String> {
        match self {
            Self::Scopes(scopes) => scopes.sessions().await,
            Self::Cgroups(cgroups) => cgroups.sessions(),
        }
    }

    /// Ends whatever runs in the session's group, and the group.
    pub async fn close(&self, id: &str) {
        match self {
            Self::Scopes(scopes) => scopes.close(id).await,
            Self::Cgroups(cgroups) => cgroups.close(id).await,
        }
    }

    /// Tidies up after a runner that ended as it was asked to. A scope goes by itself with
    /// its last process.
    pub async fn ended(&self, id: &str) {
        match self {
            Self::Scopes(_) => {}
            Self::Cgroups(cgroups) => cgroups.close(id).await,
        }
    }
}
