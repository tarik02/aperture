use std::{
    fs,
    os::fd::{AsRawFd, OwnedFd},
    path::{Path, PathBuf},
    process::Stdio,
};

use anyhow::{Context, ensure};
use aperture_runner::{Spec, Tools};
use rustix::fs::{FileType, Mode, OFlags};
use serde::Deserialize;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    process::{Child, Command},
    sync::Semaphore,
};
use uuid::Uuid;

pub struct Toolbox {
    runtime: PathBuf,
    tools: Tools,
    token: Uuid,
    pub slots: Semaphore,
}

impl Toolbox {
    pub fn new(spec: &Spec) -> Self {
        Self {
            runtime: spec.runtime_dir.clone(),
            tools: spec.tools.clone(),
            token: Uuid::new_v4(),
            slots: Semaphore::new(4),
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

    pub fn display(&self) -> PathBuf {
        self.runtime
            .join(format!("f{:016x}", Uuid::new_v4().as_u64_pair().0))
    }

    // Consume exactly the identity reply. The next byte is the viewer's RDP greeting.
    async fn connect(&self, context: &str) -> anyhow::Result<(UnixStream, u64)> {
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
        let mut size = 0;
        loop {
            let byte = connection.read_u8().await?;
            if byte == b':' {
                break;
            }
            ensure!(
                byte.is_ascii_digit() && size < 10,
                "unexpected Toolbox reply"
            );
            size = size * 10 + usize::from(byte - b'0');
        }
        let mut data = vec![0; size];
        connection.read_exact(&mut data).await?;
        let bound: Bound = serde_json::from_slice(&data)?;
        Ok((connection, bound.id))
    }

    pub async fn open(&self, display: &Path, context: &str) -> anyhow::Result<Child> {
        let (connection, id) = self.connect(context).await?;
        let program = self.program()?;
        let mut command = Command::new(&self.tools.bwrap);
        command.args(["--unshare-user-try", "--unshare-net"]);
        super::base(&mut command, &self.tools);
        super::gtk(&mut command, program, false);
        for name in ["passwd", "group", "nsswitch.conf", "hosts"] {
            command
                .arg("--ro-bind")
                .arg(self.runtime.join("etc").join(name))
                .arg(Path::new("/etc").join(name));
        }
        if Path::new("/etc/fonts").exists() {
            command.args(["--ro-bind", "/etc/fonts", "/etc/fonts"]);
        }
        command
            .args([
                "--tmpfs",
                "/profile",
                "--setenv",
                "HOME",
                "/tmp",
                "--setenv",
                "LC_ALL",
                "C.UTF-8",
                "--setenv",
                "MOZ_ENABLE_WAYLAND",
                "1",
                "--setenv",
                "XDG_SESSION_TYPE",
                "wayland",
                "--setenv",
                "XDG_RUNTIME_DIR",
                "/run",
                "--setenv",
                "WAYLAND_DISPLAY",
                "/run/wayland-0",
                "--bind",
            ])
            .arg(display)
            .arg("/run/wayland-0")
            .arg("--ro-bind")
            .arg(&self.tools.browser_shim)
            .arg("/shim")
            .args(["--", "/shim", "firefox-toolbox"])
            .arg(program)
            .arg(id.to_string())
            .stdin(Stdio::from(OwnedFd::from(connection.into_std()?)))
            .env_clear()
            .kill_on_drop(true);
        super::own(&mut command, libc::SIGKILL);
        Ok(command.spawn()?)
    }
}
