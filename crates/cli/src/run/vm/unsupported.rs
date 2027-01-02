use std::{io, path::Path, process::ExitStatus};

use anyhow::bail;
use aperture_vm::HostVideo;
use tokio::process::{Child, Command};

pub const PREFERRED_PORT: u16 = 39785;
pub const KERNEL: &str = "";
pub const CPUS_SERVING: u32 = 2;

pub struct Host;

impl Host {
    pub async fn start(_kit: &Path) -> anyhow::Result<Self> {
        bail!("--vm requires Windows x64 or Apple Silicon (macOS 27 or later)")
    }

    pub fn video(&self) -> Option<&HostVideo> {
        None
    }

    pub fn machine(&self, _kit: &Path) -> Command {
        unreachable!("Host::start always fails on unsupported targets")
    }

    pub fn spawn(&self, _command: Command) -> io::Result<Child> {
        unreachable!("Host::start always fails on unsupported targets")
    }

    pub async fn encoder_ended(&mut self) -> ExitStatus {
        std::future::pending().await
    }

    pub async fn stop(&mut self) {}
}

pub fn memory(_mib: u32) -> Vec<String> {
    Vec::new()
}

pub fn create_private_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir(path)
    }
}
