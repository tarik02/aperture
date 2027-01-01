use std::time::Duration;

use anyhow::{Context, ensure};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout},
    time::timeout,
};

pub(super) struct Monitor {
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    serial: tokio::net::TcpStream,
    partial: Vec<u8>,
    eject: Option<Value>,
}

impl Monitor {
    pub async fn connect(
        vm: &mut Child,
        listener: tokio::net::TcpListener,
    ) -> anyhow::Result<Self> {
        let mut monitor = Self {
            input: vm.stdin.take().context("missing QMP stdin")?,
            output: BufReader::new(vm.stdout.take().context("missing QMP stdout")?).lines(),
            serial: tokio::select! {
                socket = listener.accept() => socket?.0,
                status = vm.wait() => anyhow::bail!("QEMU exited during startup: {}", status?),
            },
            partial: Vec::new(),
            eject: None,
        };
        ensure!(
            monitor.receive().await?.get("QMP").is_some(),
            "expected QMP greeting"
        );
        monitor.execute("qmp_capabilities", json!({})).await?;
        Ok(monitor)
    }

    async fn receive(&mut self) -> anyhow::Result<Value> {
        let line = self
            .output
            .next_line()
            .await?
            .context("QEMU monitor closed")?;
        Ok(serde_json::from_str(&line)?)
    }

    async fn execute(&mut self, command: &str, args: Value) -> anyhow::Result<Value> {
        timeout(Duration::from_secs(8), async {
            let request = json!({"execute": command, "arguments": args});
            self.input
                .write_all(format!("{request}\r\n").as_bytes())
                .await?;
            loop {
                let mut reply = self.receive().await?;
                if let Some(event) = reply["event"].as_str() {
                    if matches!(event, "DEVICE_DELETED" | "DEVICE_UNPLUG_GUEST_ERROR") {
                        self.eject = Some(reply);
                    }
                    continue;
                }
                ensure!(
                    reply.get("return").is_some(),
                    "QEMU rejected {command}: {}",
                    reply["error"]["class"]
                );
                return Ok(reply["return"].take());
            }
        })
        .await
        .context("QEMU monitor timed out")?
    }

    pub async fn send(&mut self, line: &str) -> anyhow::Result<()> {
        self.serial
            .write_all(format!("{line}\n").as_bytes())
            .await?;
        Ok(())
    }

    pub async fn read(&mut self) -> anyhow::Result<Vec<String>> {
        let mut buffer = [0; 8192];
        match self.serial.try_read(&mut buffer) {
            Ok(0) => anyhow::bail!("guest console disconnected"),
            Ok(n) => self.partial.extend_from_slice(&buffer[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        }
        ensure!(self.partial.len() < 262144, "guest console overflow");
        let mut lines = Vec::new();
        if let Some(end) = self.partial.iter().rposition(|b| *b == b'\n') {
            for line in String::from_utf8_lossy(&self.partial[..=end]).lines() {
                if let Some(message) = line.strip_prefix("POOL ") {
                    lines.push(message.trim().to_owned());
                }
            }
            self.partial.drain(..=end);
        }
        Ok(lines)
    }

    pub async fn add(&mut self, index: u32) -> anyhow::Result<()> {
        let name = format!("ram{index}");
        self.execute(
            "object-add",
            json!({"qom-type":"memory-backend-ram","id":name,"size":512 << 20}),
        )
        .await?;
        self.execute(
            "device_add",
            json!({"driver":"pc-dimm","id":format!("dimm{index}"),"memdev":name}),
        )
        .await?;
        Ok(())
    }

    pub async fn remove(&mut self, index: u32) -> anyhow::Result<bool> {
        let name = format!("dimm{index}");
        self.eject = None;
        self.execute("device_del", json!({"id":name})).await?;
        // DEVICE_DELETED can precede the reply. Never free the backing object on a timeout or refusal.
        let removed = timeout(Duration::from_secs(12), async {
            loop {
                let event = match self.eject.take() {
                    Some(event) => event,
                    None => self.receive().await?,
                };
                if event["data"]["device"] == name {
                    match event["event"].as_str() {
                        Some("DEVICE_DELETED") => return anyhow::Ok(true),
                        Some("DEVICE_UNPLUG_GUEST_ERROR") => return Ok(false),
                        _ => {}
                    }
                }
            }
        })
        .await
        .context("timed out waiting for safe guest eject")??;
        if removed {
            self.execute("object-del", json!({"id":format!("ram{index}")}))
                .await?;
        }
        Ok(removed)
    }
}
