use std::{
    fs,
    os::fd::AsRawFd,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, ensure};
use aperture_runner::{Spec, Tools};
use rustix::fs::{FileType, Mode, OFlags};
use serde::Deserialize;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    process::Command,
    sync::{Semaphore, watch},
    time::timeout,
};
use uuid::Uuid;

pub struct Toolbox {
    runtime: PathBuf,
    tools: Tools,
    token: Uuid,
    pub slots: Semaphore,
    pub stopping: watch::Sender<bool>,
}

impl Toolbox {
    pub fn new(spec: &Spec) -> Self {
        Self {
            runtime: spec.runtime_dir.clone(),
            tools: spec.tools.clone(),
            token: Uuid::new_v4(),
            slots: Semaphore::new(4),
            stopping: watch::Sender::new(false),
        }
    }

    pub async fn shutdown(&self) {
        self.stopping.send_replace(true);
        if timeout(Duration::from_secs(2), self.stopping.closed())
            .await
            .is_err()
        {
            tracing::warn!("Firefox Toolbox did not disconnect in time");
        }
    }

    fn program(&self) -> anyhow::Result<&Path> {
        self.tools
            .firefox
            .as_deref()
            .context("Firefox is not installed")
    }

    pub(super) fn configure(&self, command: &mut Command) -> anyhow::Result<()> {
        let host = |path: &Path| match (&self.tools.browser_store, path.strip_prefix(super::STORE))
        {
            (Some(store), Ok(relative)) => store.join(relative),
            _ => path.to_owned(),
        };
        let bin = self.program()?.parent().context("no Firefox directory")?;
        let root = match fs::read_to_string(host(bin).join("aperture-firefox-root")) {
            Ok(value) => PathBuf::from(value.trim()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => bin.to_owned(),
            Err(err) => return Err(err.into()),
        };
        ensure!(
            host(&root).join("omni.ja").is_file(),
            "Firefox Toolbox needs the path to the Firefox binary, not a launcher"
        );
        let overlay = self.runtime.join("toolbox");
        let prefs = overlay.join("defaults/pref");
        fs::create_dir_all(&prefs)?;
        fs::write(
            prefs.join("aperture.js"),
            r#"pref("general.config.filename", "aperture.cfg");
pref("general.config.obscure_value", 0);
pref("general.config.sandbox_enabled", false);
"#,
        )?;
        fs::write(
            overlay.join("aperture.cfg"),
            include_str!("../native/firefox/toolbox.cfg")
                .replace("@TOKEN@", &self.token.to_string()),
        )?;
        command
            .arg("--overlay-src")
            .arg(host(&root))
            .arg("--overlay-src")
            .arg(overlay)
            .arg("--ro-overlay")
            .arg(root);
        Ok(())
    }

    // Consume exactly the identity reply. The next byte is the RDP greeting.
    pub async fn connect(&self, context: &str) -> anyhow::Result<(UnixStream, u64)> {
        #[derive(Deserialize)]
        struct Bound {
            id: u64,
        }
        // The sandbox can replace the socket. Pin its inode without following a link.
        let socket = rustix::fs::open(
            self.runtime.join("browser/shared/tools.sock"),
            OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        ensure!(
            FileType::from_raw_mode(rustix::fs::fstat(&socket)?.st_mode) == FileType::Socket,
            "expected a Toolbox socket"
        );
        let mut connection =
            UnixStream::connect(format!("/proc/self/fd/{}", socket.as_raw_fd())).await?;
        let request =
            serde_json::json!({"context": context, "token": self.token.to_string()}).to_string();
        connection
            .write_all(format!("{}:{request}", request.len()).as_bytes())
            .await?;
        let data = Self::read_packet(&mut connection, 64).await?;
        let bound: Bound = serde_json::from_slice(&data)?;
        ensure!(
            (1..(1 << 53)).contains(&bound.id),
            "invalid Firefox browser id"
        );
        Ok((connection, bound.id))
    }

    pub async fn read_packet(
        input: &mut (impl AsyncRead + Unpin),
        limit: usize,
    ) -> anyhow::Result<Vec<u8>> {
        let mut byte = input.read_u8().await?;
        timeout(Duration::from_secs(15), async {
            let mut size = 0;
            for _ in 0..8 {
                ensure!(byte.is_ascii_digit(), "invalid RDP length");
                size = size * 10 + usize::from(byte - b'0');
                ensure!(size <= limit, "oversized RDP packet");
                byte = input.read_u8().await?;
                if byte == b':' {
                    ensure!(size > 0, "empty RDP packet");
                    let mut data = vec![0; size];
                    input.read_exact(&mut data).await?;
                    return Ok(data);
                }
            }
            anyhow::bail!("invalid RDP header")
        })
        .await?
    }
}
