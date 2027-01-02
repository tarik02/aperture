//! Linux KVM host backend used by CI to test the guest image with `--vm-files`.

use std::{
    fs::{self, DirBuilder},
    io,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::ExitStatus,
};

use anyhow::Context;
use aperture_vm::HostVideo;
use tokio::process::{Child, Command};

pub const PREFERRED_PORT: u16 = 39785;
#[cfg(target_arch = "x86_64")]
pub const KERNEL: &str = "console=ttyS0 page_reporting.page_reporting_order=5 \
                          page_reporting.page_reporting_delay_ms=150";
#[cfg(target_arch = "aarch64")]
pub const KERNEL: &str = "console=ttyAMA0 page_reporting.page_reporting_order=5 \
                          page_reporting.page_reporting_delay_ms=150";
pub const CPUS_SERVING: u32 = 2;

#[cfg(target_arch = "x86_64")]
const QEMU_BINARY: &str = "qemu-system-x86_64";
#[cfg(target_arch = "aarch64")]
const QEMU_BINARY: &str = "qemu-system-aarch64";

#[cfg(target_arch = "x86_64")]
const MACHINE: &str = "q35,accel=kvm";
#[cfg(target_arch = "aarch64")]
const MACHINE: &str = "virt,accel=kvm";

pub struct Host {
    qemu: PathBuf,
    gl: bool,
}

impl Host {
    pub async fn start(kit: &Path) -> anyhow::Result<Self> {
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open("/dev/kvm")
            .context("Linux --vm --vm-files requires KVM access (/dev/kvm)")?;
        let local = kit.join(QEMU_BINARY);
        let qemu = if local.is_file() {
            local
        } else {
            PathBuf::from(QEMU_BINARY)
        };
        let gl = has_render_node() && supports_egl_headless(&qemu).await;
        Ok(Self { qemu, gl })
    }

    pub fn video(&self) -> Option<&HostVideo> {
        None
    }

    pub fn machine(&self, _kit: &Path) -> Command {
        let mut command = Command::new(&self.qemu);
        command.args(["-machine", MACHINE]);
        if self.gl {
            command
                .args(["-display", "egl-headless,gl=on"])
                .args(["-device", "virtio-gpu-gl-pci,blob=on,hostmem=1G"]);
        } else {
            command.args(["-display", "none"]);
        }
        command.args([
            "-device",
            "virtio-balloon-pci,disable-legacy=on,free-page-reporting=on",
        ]);
        command
    }

    pub fn spawn(&self, mut command: Command) -> io::Result<Child> {
        // Kill QEMU immediately if the CLI dies, including on SIGKILL.
        // Safety: getpid, prctl(PR_SET_PDEATHSIG), getppid and _exit are async-signal-safe.
        let parent = unsafe { libc::getpid() };
        unsafe {
            command.pre_exec(move || {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 {
                    return Err(io::Error::last_os_error());
                }
                if libc::getppid() != parent {
                    libc::_exit(1);
                }
                Ok(())
            });
        }
        command.spawn()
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
    DirBuilder::new().mode(0o700).create(path)
}

fn has_render_node() -> bool {
    fs::read_dir("/dev/dri").is_ok_and(|entries| {
        entries.flatten().any(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with("renderD"))
        })
    })
}

async fn supports_egl_headless(qemu: &Path) -> bool {
    Command::new(qemu)
        .args(["-display", "help"])
        .output()
        .await
        .is_ok_and(|out| {
            out.status.success()
                && String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .any(|line| line.trim() == "egl-headless")
        })
}
