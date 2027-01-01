//! One local controller owns the VM and its pipes. Slots are disposable, not separate trust domains.
mod memory;
mod qmp;

use std::{
    io::{BufRead, IsTerminal, Read, Seek, SeekFrom, Write},
    net::{Ipv4Addr, TcpListener},
    path::Path,
    process::{ExitCode, Stdio},
    time::Duration,
};

use anyhow::{Context, ensure};
use serde_json::{Value, json};
use tokio::{
    process::Child,
    sync::mpsc,
    time::{interval, timeout},
};

use self::{memory::Memory, qmp::Monitor};
use super::{Encoder, Guest, Run, Scratch, Session, secret};

fn emit(event: Value) -> std::io::Result<()> {
    writeln!(std::io::stdout().lock(), "{event}")
}

fn invalid(message: &str) -> std::io::Result<()> {
    emit(json!({"event":"error", "message":message}))
}

struct Slot {
    port: u16,
    tokens: Vec<String>,
    active: bool,
}

struct Pool {
    vm: Child,
    listener: Option<tokio::net::TcpListener>,
    encoders: Vec<Encoder>,
    slots: Vec<Slot>,
    memory: Memory,
    proof: Option<String>,
    _auth: Scratch,
}

pub(in crate::run) fn validate(run: &Run) -> anyhow::Result<()> {
    let Some(count) = run.vm_pool else {
        return Ok(());
    };
    ensure!(
        !std::io::stdout().is_terminal() && !std::io::stdin().is_terminal(),
        "--vm-pool requires private pipes; session credentials must not go to a terminal"
    );
    if let Some(max) = run.vm_memory {
        Memory::new(max, count.into())?;
    }
    Ok(())
}

pub(super) async fn run(
    kit: &Path,
    guest: &Guest,
    run: &Run,
    count: usize,
) -> anyhow::Result<ExitCode> {
    let interrupt = super::interrupted();
    tokio::pin!(interrupt);
    let mut pool = tokio::select! {
        biased;
        () = &mut interrupt => return Ok(ExitCode::SUCCESS),
        result = timeout(Duration::from_secs(30), Pool::launch(kit, guest, run, count)) => {
            result.context("pool launcher timed out")??
        }
    };
    let result = tokio::select! {
        () = &mut interrupt => Ok(()),
        result = pool.serve() => result,
    };
    let _ = pool.vm.kill().await;
    for mut helper in pool.encoders {
        let _ = helper.child.kill().await;
    }
    result.map(|()| ExitCode::SUCCESS)
}

impl Pool {
    async fn launch(kit: &Path, guest: &Guest, run: &Run, count: usize) -> anyhow::Result<Self> {
        let default_memory = if cfg!(windows) {
            4096
        } else {
            1536 + 512 * count as u32
        };
        let max = run.vm_memory.unwrap_or(default_memory);
        let memory = Memory::new(max, count)?;
        let (session, first) = Session::reserve(kit, false)?;
        let mut reservations = vec![first];
        let (auth, mut file) = Scratch::create(kit.join(&session.auth), 4096)?;
        let mut command = super::machine(kit, true, None);
        super::configure(&mut command, kit, guest, &session)?;
        let mut boot = format!("{} pool={count} zr=1024 psi=1 ra8", super::console());
        let mut shared_listener = None;
        if cfg!(windows) {
            boot.push_str(" elastic");
        } else {
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            if kit.join("hvf-reclaim-v1").is_file() {
                boot.push_str(concat!(
                    " trim_idle page_reporting.page_reporting_order=5",
                    " page_reporting.page_reporting_delay_ms=150",
                ));
                command.args([
                    "-device",
                    concat!(
                        "virtio-balloon-pci,disable-legacy=on,",
                        "free-page-reporting=on,x-hvf-reclaim=on",
                    ),
                ]);
            }
            let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
            #[cfg(unix)]
            {
                use std::os::fd::AsRawFd;
                let fd = socket.as_raw_fd();
                ensure!(fd >= 3, "missing standard descriptors");
                command.env("APERTURE_HOST_ENCODER", format!("fd:{fd}"));
                // The socket lives through spawn. Change its flags only in the child.
                unsafe {
                    command.pre_exec(move || {
                        if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                            return Err(std::io::Error::last_os_error());
                        }
                        Ok(())
                    });
                }
            }
            shared_listener = Some(socket);
        }
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let address = format!(
            "socket,id=pool,host=127.0.0.1,port={},server=off",
            listener.local_addr()?.port()
        );
        // On HVF, additional vCPUs contend with VirGL rendering in the QEMU main loop.
        let cpus = run
            .vm_cpus
            .unwrap_or(if cfg!(windows) { 2 * count as u32 } else { 2 });
        command
            .args([
                "-append",
                &boot,
                "-smp",
                &cpus.to_string(),
                "-m",
                &memory.layout(),
            ])
            .args([
                "-chardev",
                &address,
                "-serial",
                "chardev:pool",
                "-qmp",
                "stdio",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let mut slots = Vec::new();
        let mut encoders = Vec::new();
        for i in 0..count {
            if i != 0 {
                reservations.push(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?);
            }
            let port = reservations[i].local_addr()?.port();
            super::network(&mut command, i, port);
            let suffix = if i == 0 {
                String::new()
            } else {
                format!("_{}", i + 1)
            };
            let key = secret();
            let bridge = secret();
            command.env(format!("APERTURE_BRIDGE_KEY{suffix}"), &bridge);
            let encoder_port = if let Some(socket) = &shared_listener {
                command.env(format!("APERTURE_ENCODER_KEY{suffix}"), &key);
                socket.local_addr()?.port()
            } else {
                let helper = super::encoder(kit, None, &key, Some(&bridge)).await?;
                let number = helper.port;
                encoders.push(helper);
                number
            };
            file.seek(SeekFrom::Start((256 * i + 64) as u64))?;
            write!(file, "{encoder_port:05}{key}{bridge}")?;
            let mut tokens = Vec::new();
            for round in 0..16 {
                let token = secret();
                file.seek(SeekFrom::Start((1024 + 64 * (3 * round + i)) as u64))?;
                file.write_all(token.as_bytes())?;
                tokens.push(token);
            }
            tokens.reverse();
            slots.push(Slot {
                port,
                tokens,
                active: false,
            });
        }
        let proof = secret();
        file.seek(SeekFrom::Start(768))?;
        file.write_all(proof.as_bytes())?;
        drop(file);
        drop(reservations);
        let vm = command.spawn().context("failed to start pooled QEMU")?;
        Ok(Self {
            vm,
            listener: Some(listener),
            encoders,
            slots,
            memory,
            proof: Some(proof),
            _auth: auth,
        })
    }

    fn active(&self) -> Vec<usize> {
        self.slots
            .iter()
            .enumerate()
            .filter_map(|(i, s)| s.active.then_some(i + 1))
            .collect()
    }

    async fn serve(&mut self) -> anyhow::Result<()> {
        let mut monitor = timeout(
            Duration::from_secs(15),
            Monitor::connect(
                &mut self.vm,
                self.listener.take().context("missing console")?,
            ),
        )
        .await??;
        timeout(Duration::from_secs(50), self.expect(&mut monitor, "READY"))
            .await
            .context("pool guest boot timeout")??;
        emit(json!({"event":"ready"}))?;
        let (sender, mut input) = mpsc::channel(8);
        std::thread::spawn(move || {
            let mut input = std::io::stdin().lock();
            loop {
                let mut line = String::new();
                let Ok(1..=256) = input.by_ref().take(257).read_line(&mut line) else {
                    break;
                };
                if sender.blocking_send(line).is_err() {
                    break;
                }
            }
        });
        let mut tick = interval(Duration::from_millis(250));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = tick.tick() => {
                    ensure!(self.vm.try_wait()?.is_none(), "pooled VM exited");
                    for helper in &mut self.encoders {
                        ensure!(helper.child.try_wait()?.is_none(), "pool encoder exited");
                    }
                    self.receive(&mut monitor, "").await?;
                }
                line = input.recv() => {
                    let Some(line) = line else { return Ok(()) };
                    if line.trim() == "quit" { return Ok(()) }
                    self.command(&mut monitor, &line).await?;
                }
            }
        }
    }

    async fn command(&mut self, monitor: &mut Monitor, line: &str) -> anyhow::Result<()> {
        match line.split_whitespace().collect::<Vec<_>>().as_slice() {
            ["status"] => {
                let status = json!({
                    "event": "status",
                    "active": self.active(),
                    "memory": self.memory.target,
                    "available": self.memory.available,
                    "some": self.memory.some,
                    "full": self.memory.full,
                });
                emit(status)?;
            }
            [op @ ("start" | "stop"), id] => {
                let n = id.parse().unwrap_or(0);
                if (1..=self.slots.len()).contains(&n) {
                    timeout(
                        Duration::from_secs(40),
                        self.transition(monitor, n, *op == "start"),
                    )
                    .await
                    .context("pool transition timeout")??;
                } else {
                    invalid("invalid slot")?;
                }
            }
            _ => invalid("expected start N, stop N, status or quit")?,
        }
        Ok(())
    }

    async fn transition(
        &mut self,
        monitor: &mut Monitor,
        n: usize,
        start: bool,
    ) -> anyhow::Result<()> {
        if self.slots[n - 1].active == start {
            invalid("slot already in requested state")?;
        } else if start {
            if !self.memory.can_admit(self.active().len() + 1) {
                invalid("insufficient guest memory; close a tab or retry once pressure subsides")?;
                return Ok(());
            }
            let Some(token) = self.slots[n - 1].tokens.pop() else {
                invalid("slot exhausted; restart the pool")?;
                return Ok(());
            };
            let round = 15 - self.slots[n - 1].tokens.len();
            self.memory.admit(monitor, self.active().len() + 1).await?;
            monitor.send(&format!("start {n} {round}")).await?;
            if !self.expect(monitor, &format!("STARTED {n}")).await? {
                invalid("guest discarded slot after failed startup")?;
                return Ok(());
            }
            let port = self.slots[n - 1].port;
            let url = format!("http://127.0.0.1:{port}");
            let probe = super::super::ready(
                &mut self.vm,
                &url,
                &token,
                Duration::from_millis(750),
                Duration::from_millis(50),
            );
            if !matches!(timeout(Duration::from_secs(20), probe).await, Ok(Ok(()))) {
                monitor.send(&format!("stop {n}")).await?;
                self.expect(monitor, &format!("STOPPED {n}")).await?;
                invalid("runner did not become ready; discarded slot")?;
                return Ok(());
            }
            self.slots[n - 1].active = true;
            emit(json!({"event":"started", "slot":n, "port":port, "token":token}))?;
        } else {
            monitor.send(&format!("stop {n}")).await?;
            self.expect(monitor, &format!("STOPPED {n}")).await?;
        }
        Ok(())
    }

    async fn expect(&mut self, monitor: &mut Monitor, expected: &str) -> anyhow::Result<bool> {
        loop {
            if let Some(accepted) = self.receive(monitor, expected).await? {
                return Ok(accepted);
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    }

    async fn receive(
        &mut self,
        monitor: &mut Monitor,
        expected: &str,
    ) -> anyhow::Result<Option<bool>> {
        let mut found = None;
        for line in monitor.read().await? {
            if let Some(proof) = self.proof.take() {
                ensure!(
                    line.strip_prefix("HELLO ") == Some(proof.as_str()),
                    "missing guest console proof"
                );
                continue;
            }
            if line == expected {
                found = Some(true);
            }
            match line.split_whitespace().collect::<Vec<_>>().as_slice() {
                ["STAT", fields @ ..] => {
                    self.memory
                        .observe(monitor, self.active().len(), fields)
                        .await?
                }
                ["STOPPED", id] => {
                    let n = id.parse::<usize>()?;
                    ensure!((1..=self.slots.len()).contains(&n), "invalid guest slot");
                    if std::mem::take(&mut self.slots[n - 1].active) {
                        emit(json!({"event":"stopped", "slot":n}))?;
                    }
                }
                ["DISCARDED", id] if expected.strip_prefix("STARTED ") == Some(*id) => {
                    found = Some(false)
                }
                ["DISCARDED" | "ERROR", ..] => {
                    anyhow::bail!("guest supervisor rejected transition")
                }
                _ => {}
            }
        }
        Ok(found)
    }
}
