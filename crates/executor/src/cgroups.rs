//! Sessions in plain control groups (cgroup v2), for a machine without systemd. They are
//! made below a group whose directory, `cgroup.procs` and `cgroup.subtree_control` belong
//! to the executor's user: `sessions/<id>` for each session, and `executor` for itself.

use std::{
    fs::{self, File},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use anyhow::Context;
use tokio::{process::Command, time::sleep};
use tracing::warn;

use crate::{groups::Usage, limits::Limits};

/// Microseconds over which a session's processor time is counted.
const CPU_PERIOD: u64 = 100_000;
/// The least the kernel takes of them.
const CPU_LEAST: u64 = 1_000;
const KILLED_WITHIN: Duration = Duration::from_secs(10);

pub struct Cgroups {
    sessions: PathBuf,
}

impl Cgroups {
    /// Takes over the delegated group, which the executor is started in.
    pub fn new(delegated: &Path) -> anyhow::Result<Self> {
        let own = delegated.join("executor");
        let sessions = delegated.join("sessions");
        for group in [&own, &sessions] {
            match fs::create_dir(group) {
                Err(err) if err.kind() != ErrorKind::AlreadyExists => {
                    return Err(err).with_context(|| format!("failed to make {}", group.display()));
                }
                _ => {}
            }
        }
        // Only a group without processes of its own may hand its controllers on.
        write(&own.join("cgroup.procs"), &std::process::id().to_string())?;
        for group in [delegated, &sessions] {
            write(&group.join("cgroup.subtree_control"), "+cpu +memory +pids")?;
        }
        Ok(Self { sessions })
    }

    fn group(&self, id: &str) -> PathBuf {
        self.sessions.join(id)
    }

    pub fn start(&self, id: &str, limits: &Limits, program: &Path) -> io::Result<Command> {
        let group = self.group(id);
        fs::create_dir(&group)?;
        if let Some(memory) = limits.memory {
            write(&group.join("memory.max"), &memory.to_string())?;
            // As for a scope: no swap unless it is given any.
            let swap = limits.swap.unwrap_or(0);
            write(&group.join("memory.swap.max"), &swap.to_string())?;
        }
        if let Some(cpus) = limits.cpus {
            let quota = ((cpus * CPU_PERIOD as f64) as u64).max(CPU_LEAST);
            write(&group.join("cpu.max"), &format!("{quota} {CPU_PERIOD}"))?;
        }
        if let Some(tasks) = limits.tasks {
            write(&group.join("pids.max"), &tasks.to_string())?;
        }
        let processes = File::options()
            .write(true)
            .open(group.join("cgroup.procs"))?;
        let mut command = Command::new(program);
        // Safety: a write alone, which is allowed between fork and exec. 0 is the writer.
        unsafe { command.pre_exec(move || (&processes).write_all(b"0")) };
        Ok(command)
    }

    pub fn usage(&self, id: &str) -> Option<Usage> {
        Usage::of(&self.group(id))
    }

    pub fn sessions(&self) -> Vec<String> {
        let groups = match fs::read_dir(&self.sessions) {
            Ok(groups) => groups,
            Err(err) => {
                warn!(%err, "failed to list the sessions' control groups");
                return Vec::new();
            }
        };
        groups
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect()
    }

    pub async fn close(&self, id: &str) {
        if let Err(err) = end(&self.group(id)).await {
            warn!(session = %id, %err, "failed to end what a session left");
        }
    }
}

async fn end(group: &Path) -> io::Result<()> {
    if !group.exists() {
        return Ok(());
    }
    write(&group.join("cgroup.kill"), "1")?;
    let deadline = Instant::now() + KILLED_WITHIN;
    loop {
        match fs::remove_dir(group) {
            // What was killed is gone a moment later.
            Err(err) if err.kind() == ErrorKind::ResourceBusy && Instant::now() < deadline => {
                sleep(Duration::from_millis(5)).await;
            }
            removed => return removed,
        }
    }
}

/// Writes to a file that is there, and says which one where that fails.
fn write(path: &Path, value: &str) -> io::Result<()> {
    File::options()
        .write(true)
        .open(path)
        .and_then(|mut file| file.write_all(value.as_bytes()))
        .map_err(|err| io::Error::new(err.kind(), format!("{}: {err}", path.display())))
}
