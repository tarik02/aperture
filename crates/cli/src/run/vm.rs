//! A local VM with one executor in it. Its sessions, their browsers and their profiles live
//! only in the guest's memory.

use std::{
    fs,
    io::{IsTerminal, Write},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{ExitCode, ExitStatus, Stdio},
    time::Duration,
};

use anyhow::{Context, bail, ensure};
use aperture_vm::{Config, Secret};
use serde_json::json;
use tokio::{
    process::{Child, Command},
    time::timeout,
};
use tracing::warn;

use self::{executor::Executor, host::Host};
use super::Run;

mod executor;
#[cfg_attr(windows, path = "vm/windows.rs")]
#[cfg_attr(unix, path = "vm/macos.rs")]
mod host;

/// Where a guest on QEMU's user network reaches the host's loopback.
const GATEWAY: Ipv4Addr = Ipv4Addr::new(10, 0, 2, 2);
const START_WITHIN: Duration = Duration::from_secs(60);
/// How much of the guest's log an error tells.
const LOG_LINES: usize = 30;

/// WINQ can exceed MAX_PATH if it appends a relative cache path to the host directory.
pub(super) struct Guest {
    pub boot: PathBuf,
    pub session: PathBuf,
    pub mesa: PathBuf,
    pub runner: Option<PathBuf>,
}

impl Guest {
    pub fn local(kit: &Path) -> Self {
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

pub(super) fn validate(run: &Run) -> anyhow::Result<()> {
    ensure!(
        !run.vm_serve || !std::io::stdout().is_terminal(),
        "--vm-serve prints a credential: give it a private pipe, not a terminal"
    );
    Ok(())
}

pub(super) async fn run(kit: &Path, guest: &Guest, run: &Run) -> anyhow::Result<ExitCode> {
    ensure!(
        cfg!(any(
            all(windows, target_arch = "x86_64"),
            all(target_os = "macos", target_arch = "aarch64")
        )),
        "--vm requires Windows x64 or Apple Silicon"
    );
    let kit = std::path::absolute(kit)?;
    let interrupt = interrupted();
    tokio::pin!(interrupt);
    let mut vm = tokio::select! {
        biased;
        () = &mut interrupt => return Ok(ExitCode::SUCCESS),
        vm = Vm::start(&kit, guest, run) => vm?,
    };
    let result = tokio::select! {
        biased;
        () = &mut interrupt => Ok(()),
        result = vm.attend(run) => result.map_err(|err| vm.with_log(err)),
    };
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
    // Last, as its files are open for as long as the others run.
    files: RunDir,
}

impl Vm {
    async fn start(kit: &Path, guest: &Guest, run: &Run) -> anyhow::Result<Self> {
        let files = RunDir::create()?;
        let host = Host::start(kit).await?;
        let config = Config {
            token: secret(),
            host_video: host.video().cloned(),
        };
        files.write("config.raw", &config.to_disk()?)?;

        // The workbench keeps its settings by address: the same one each time, if it is free.
        let reserved = TcpListener::bind((Ipv4Addr::LOCALHOST, host::PREFERRED_PORT))
            .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))?;
        let port = reserved.local_addr()?.port();
        let mut command = host.machine(kit);
        configure(&mut command, kit, guest, &files, run, port)?;
        drop(reserved);
        Ok(Self {
            qemu: host.spawn(command).context("failed to start QEMU")?,
            host,
            executor: Executor::new(port, config.token)?,
            files,
        })
    }

    /// Returns when the VM is no longer wanted, and fails if it ends before.
    async fn attend(&mut self, run: &Run) -> anyhow::Result<()> {
        timeout(START_WITHIN, self.ready())
            .await
            .context("the VM did not start in time")??;
        let url = &self.executor.url;
        let token = self.executor.token.expose();
        if run.vm_serve {
            print(&json!({"url": url, "token": token}).to_string())?;
            return tokio::select! {
                result = self.ended() => result,
                () = input_closed() => Ok(()),
            };
        }
        let id = self.executor.create_session().await?;
        let tab = if run.demo {
            self.executor.open_demo(&id).await?;
            2
        } else {
            1
        };
        let workbench = format!("{url}/sessions/{id}/?pixels=frames&tab={tab}");
        print(&workbench)?;
        if !run.no_open {
            super::open(&format!("{workbench}&token={token}"));
        }
        self.ended().await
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

    /// The VM ends only by failing. Without the host's encoder its sessions go on, and the
    /// guest encodes.
    async fn ended(&mut self) -> anyhow::Result<()> {
        tokio::select! {
            status = self.qemu.wait() => return Err(ended(status?)),
            status = self.host.encoder_ended() => {
                warn!("the host encoder ended ({status}); the guest encodes");
            }
        }
        Err(ended(self.qemu.wait().await?))
    }

    async fn stop(&mut self) {
        match self.qemu.try_wait() {
            Ok(Some(status)) => warn!("QEMU had ended by itself: {status}"),
            _ => {
                let _ = self.qemu.kill().await;
            }
        }
        self.host.stop().await;
    }

    fn with_log(&self, err: anyhow::Error) -> anyhow::Error {
        let log = fs::read(self.files.path("guest.log")).unwrap_or_default();
        let log = String::from_utf8_lossy(&log);
        let lines: Vec<&str> = log.lines().collect();
        let last = lines[lines.len().saturating_sub(LOG_LINES)..].join("\n");
        err.context(format!("the VM failed; its guest logged last:\n{last}\n"))
    }
}

fn ended(status: ExitStatus) -> anyhow::Error {
    anyhow::anyhow!("QEMU ended: {status}")
}

fn print(line: &str) -> std::io::Result<()> {
    writeln!(std::io::stdout().lock(), "{line}")
}

/// Whoever started this process is gone, or has no more use for the VM.
async fn input_closed() {
    let (closed, wait) = tokio::sync::oneshot::channel();
    // tokio's own reader would keep the process from ending while the input is open.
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

/// What one run keeps on disk, for its user alone.
struct RunDir(PathBuf);

impl RunDir {
    fn create() -> anyhow::Result<Self> {
        let runs = dirs::cache_dir()
            .context("no user cache directory")?
            .join("aperture/gpu/runs");
        fs::create_dir_all(&runs)?;
        let path = runs.join(uuid::Uuid::new_v4().simple().to_string());
        host::create_private_dir(&path)
            .with_context(|| format!("failed to make {}", path.display()))?;
        Ok(Self(path))
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn write(&self, name: &str, content: &[u8]) -> anyhow::Result<()> {
        let path = self.path(name);
        fs::write(&path, content).with_context(|| format!("failed to write {}", path.display()))
    }
}

impl Drop for RunDir {
    fn drop(&mut self) {
        if let Err(err) = fs::remove_dir_all(&self.0) {
            warn!(path = %self.0.display(), "remove this private directory manually: {err}");
        }
    }
}

/// What the VM is the same in on every host.
fn configure(
    command: &mut Command,
    kit: &Path,
    guest: &Guest,
    files: &RunDir,
    run: &Run,
    port: u16,
) -> anyhow::Result<()> {
    let (memory, cpus) = if run.vm_serve {
        (4096, host::CPUS_SERVING)
    } else {
        (2048, 2)
    };
    let memory = run.vm_memory.unwrap_or(memory);
    command
        // The kit's libraries and firmware are found from here.
        .current_dir(kit)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .kill_on_drop(true)
        .args(["-name", "Aperture-GPU", "-no-reboot", "-nodefaults"])
        .args(["-cpu", "host", "-smp"])
        .arg(run.vm_cpus.unwrap_or(cpus).to_string())
        .arg("-m")
        .arg(memory.to_string())
        .args(host::memory(memory))
        .arg("-kernel")
        .arg(guest.boot.join("kernel"))
        .arg("-initrd")
        .arg(guest.boot.join("initrd"))
        .arg("-append")
        .arg(format!("{} quiet panic=1", host::KERNEL))
        .arg("-serial")
        .arg(format!("file:{}", utf8(&files.path("guest.log"))?))
        .args(["-device", "virtio-net-pci,netdev=net,romfile=", "-netdev"])
        .arg(format!("user,id=net,hostfwd=tcp:127.0.0.1:{port}-:7900"));
    let config = files.path("config.raw");
    let disks = [guest.session.as_path(), &guest.mesa, &config];
    for (number, disk) in disks.into_iter().chain(guest.runner.as_deref()).enumerate() {
        command
            .arg("-drive")
            .arg(format!(
                "file={},format=raw,if=none,id=disk{number},readonly=on",
                utf8(disk)?.replace(',', ",,")
            ))
            .arg("-device")
            .arg(format!("virtio-blk-pci,drive=disk{number}"));
    }
    Ok(())
}

fn utf8(path: &Path) -> anyhow::Result<&str> {
    match path.to_str() {
        Some(path) => Ok(path),
        None => bail!("{} is not a path QEMU takes", path.display()),
    }
}
