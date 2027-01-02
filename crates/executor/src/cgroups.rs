//! Direct cgroup v2 session management for systems without systemd.
//! Places the executor in `executor/` and each session in `sessions/<id>/` under a delegated cgroup.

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

const CPU_PERIOD_US: u64 = 100_000;
const CPU_MIN_QUOTA_US: u64 = 1_000;
const KILLED_WITHIN: Duration = Duration::from_secs(10);

pub struct Cgroups {
    sessions: PathBuf,
}

impl Cgroups {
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
        // Move the executor into a leaf cgroup first: cgroup v2 forbids enabling subtree
        // controllers on a group that still contains processes.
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
            // Match systemd scope behavior: disable swap unless explicitly configured.
            let swap = limits.swap.unwrap_or(0);
            write(&group.join("memory.swap.max"), &swap.to_string())?;
        }
        if let Some(cpus) = limits.cpus {
            let quota = ((cpus * CPU_PERIOD_US as f64) as u64).max(CPU_MIN_QUOTA_US);
            write(&group.join("cpu.max"), &format!("{quota} {CPU_PERIOD_US}"))?;
        }
        if let Some(tasks) = limits.tasks {
            write(&group.join("pids.max"), &tasks.to_string())?;
        }
        let processes = File::options()
            .write(true)
            .open(group.join("cgroup.procs"))?;
        let mut command = Command::new(program);
        // Safety: writing "0" moves the forked child into the session cgroup; write(2) is async-signal-safe.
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
                warn!(%err, "failed to list session cgroups");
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
            warn!(session = %id, %err, "failed to remove session cgroup");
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
            Err(err) if err.kind() == ErrorKind::ResourceBusy && Instant::now() < deadline => {
                sleep(Duration::from_millis(5)).await;
            }
            removed => return removed,
        }
    }
}

fn write(path: &Path, value: &str) -> io::Result<()> {
    File::options()
        .write(true)
        .open(path)
        .and_then(|mut file| file.write_all(value.as_bytes()))
        .map_err(|err| io::Error::new(err.kind(), format!("{}: {err}", path.display())))
}
