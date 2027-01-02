//! Manages a local VM running one executor; sessions live only in guest memory.

mod executor;
#[cfg(all(windows, target_arch = "x86_64"))]
#[path = "vm/windows.rs"]
mod host;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[path = "vm/macos.rs"]
mod host;
#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
#[path = "vm/linux.rs"]
mod host;
#[cfg(not(any(
    all(windows, target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64"),
    all(
        target_os = "linux",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ),
)))]
#[path = "vm/unsupported.rs"]
mod host;
mod qemu;
mod run_dir;

use std::{
    fs,
    io::Write,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{ExitCode, ExitStatus},
    time::Duration,
};

use anyhow::{Context, anyhow};
use aperture_vm::{Config, Secret};
use serde::Serialize;
use tokio::{process::Child, time::timeout};
use tracing::warn;

use self::{executor::Executor, host::Host, run_dir::RunDir};
use super::runtime;

/// Host loopback as reached from QEMU's user-mode network.
#[cfg(any(
    all(windows, target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64"),
))]
const GATEWAY: Ipv4Addr = Ipv4Addr::new(10, 0, 2, 2);
const START_WITHIN: Duration = Duration::from_secs(60);
const LOG_LINES: usize = 30;

/// Paths to the guest layers; kept relative for local kits so Windows stays below MAX_PATH.
pub(super) struct Guest {
    pub boot: PathBuf,
    pub session: PathBuf,
    pub mesa: PathBuf,
    pub runner: Option<PathBuf>,
}

impl Guest {
    pub fn local(kit: &Path) -> Self {
        if kit.join("boot/kernel").is_file() {
            return Self {
                boot: PathBuf::from("boot"),
                session: PathBuf::from("session/session.sqfs"),
                mesa: PathBuf::from("mesa/mesa.sqfs"),
                runner: kit
                    .join("runner/runner.sqfs")
                    .is_file()
                    .then(|| PathBuf::from("runner/runner.sqfs")),
            };
        }
        Self {
            boot: PathBuf::new(),
            session: "session.sqfs".into(),
            mesa: "mesa.sqfs".into(),
            runner: kit
                .join("runner.sqfs")
                .is_file()
                .then(|| "runner.sqfs".into()),
        }
    }
}

pub(super) enum Source {
    Local(PathBuf),
    Release { version: Option<String> },
}

pub(super) enum Mode {
    Session { open_browser: bool },
    Serve,
}

pub(super) struct Options {
    pub source: Source,
    pub mode: Mode,
    pub memory_mib: Option<u32>,
    pub cpus: Option<u32>,
}

impl Options {
    pub(super) fn serves(&self) -> bool {
        matches!(self.mode, Mode::Serve)
    }
}

#[derive(Serialize)]
struct ServeInfo<'a> {
    url: &'a str,
    token: &'a str,
}

pub(super) async fn launch(options: Options) -> anyhow::Result<ExitCode> {
    let (kit, guest) = match &options.source {
        Source::Local(dir) => (dir.clone(), Guest::local(dir)),
        Source::Release { version } => {
            let asked = version.as_deref().unwrap_or(aperture_release::VERSION);
            let installed = tokio::select! {
                result = runtime::install(asked) => Some(result?),
                () = super::interrupted() => None,
            };
            match installed {
                Some(installed) => (installed.kit, installed.guest),
                None => return Ok(ExitCode::SUCCESS),
            }
        }
    };
    run(&kit, &guest, &options).await
}

pub(super) async fn run(kit: &Path, guest: &Guest, options: &Options) -> anyhow::Result<ExitCode> {
    let kit = std::path::absolute(kit)?;
    let interrupt = interrupted();
    tokio::pin!(interrupt);
    let mut vm = tokio::select! {
        biased;
        () = &mut interrupt => return Ok(ExitCode::SUCCESS),
        vm = Vm::start(&kit, guest, options) => vm?,
    };
    let result = tokio::select! {
        biased;
        () = &mut interrupt => Ok(()),
        result = vm.attend(options) => result.map_err(|err| vm.with_log(err)),
    };
    if let (Ok(()), Ok(Some(status))) = (&result, vm.qemu.try_wait()) {
        warn!("QEMU exited unexpectedly: {status}");
    }
    vm.stop().await;
    result.map(|()| ExitCode::SUCCESS)
}

async fn interrupted() {
    #[cfg(unix)]
    if let Ok(mut term) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
    {
        tokio::select! {
            _ = term.recv() => (),
            () = super::interrupted() => (),
        }
        return;
    }
    super::interrupted().await;
}

struct Vm {
    qemu: Child,
    host: Host,
    executor: Executor,
    // Dropped last so config.raw and guest.log stay on disk until QEMU and host stop.
    files: RunDir,
}

impl Vm {
    async fn start(kit: &Path, guest: &Guest, options: &Options) -> anyhow::Result<Self> {
        let host = Host::start(kit).await?;
        let files = RunDir::create()?;
        let config = Config {
            token: secret(),
            host_video: host.video().cloned(),
        };
        files.write("config.raw", &config.to_disk()?)?;

        // Reuse the same port when free so browser workbench settings persist per origin.
        let reserved = TcpListener::bind((Ipv4Addr::LOCALHOST, host::PREFERRED_PORT))
            .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))?;
        let port = reserved.local_addr()?.port();
        let mut command = host.machine(kit);
        qemu::configure(&mut command, kit, guest, &files, options, port)?;
        drop(reserved);
        Ok(Self {
            qemu: host.spawn(command).context("failed to start QEMU")?,
            host,
            executor: Executor::new(port, config.token)?,
            files,
        })
    }

    async fn attend(&mut self, options: &Options) -> anyhow::Result<()> {
        timeout(START_WITHIN, self.ready())
            .await
            .context("the VM did not start in time")??;
        let url = &self.executor.url;
        let token = self.executor.token.expose();
        match options.mode {
            Mode::Serve => {
                print(&serde_json::to_string(&ServeInfo { url, token })?)?;
                tokio::select! {
                    result = self.ended() => result,
                    () = input_closed() => Ok(()),
                }
            }
            Mode::Session { open_browser } => {
                let id = self.executor.create_session().await?;
                let workbench = format!("{url}/sessions/{id}/?pixels=frames&tab=1&token={token}");
                print(&workbench)?;
                if open_browser {
                    super::open(&workbench);
                }
                self.ended().await
            }
        }
    }

    async fn ready(&mut self) -> anyhow::Result<()> {
        while !self.executor.healthy().await {
            if let Some(status) = self.qemu.try_wait()? {
                return Err(ended(status));
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        Ok(())
    }

    /// Runs until QEMU exits; if the host encoder dies, sessions fall back to guest encoding.
    async fn ended(&mut self) -> anyhow::Result<()> {
        tokio::select! {
            status = self.qemu.wait() => return Err(ended(status?)),
            status = self.host.encoder_ended() => {
                warn!(
                    "the host encoder exited ({status}): video will be slower until you restart this command"
                );
            }
        }
        Err(ended(self.qemu.wait().await?))
    }

    async fn stop(&mut self) {
        let _ = self.qemu.kill().await;
        self.host.stop().await;
    }

    fn with_log(&self, err: anyhow::Error) -> anyhow::Error {
        let Ok(log) = fs::read_to_string(self.files.path("guest.log")) else {
            return err;
        };
        let tail: Vec<_> = log.lines().rev().take(LOG_LINES).collect();
        if tail.is_empty() {
            return err;
        }
        let tail = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
        err.context(format!("guest log:\n{tail}"))
    }
}

fn ended(status: ExitStatus) -> anyhow::Error {
    anyhow!("QEMU exited ({status})")
}

fn print(line: &str) -> std::io::Result<()> {
    writeln!(std::io::stdout().lock(), "{line}")
}

async fn input_closed() {
    let (closed, wait) = tokio::sync::oneshot::channel();
    // Use an OS thread so tokio does not block process shutdown while stdin stays open.
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
        let _ = closed.send(());
    });
    let _ = wait.await;
}

fn secret() -> Secret {
    let half = || uuid::Uuid::new_v4().simple();
    Secret::new(format!("{}{}", half(), half()))
}
