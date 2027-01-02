//! QEMU on Apple's Hypervisor framework. The bridge in it encodes with VideoToolbox.

use std::{
    fs::DirBuilder,
    io,
    net::{Ipv4Addr, SocketAddrV4, TcpListener},
    os::{fd::AsRawFd, unix::fs::DirBuilderExt},
    path::Path,
    process::ExitStatus,
};

use aperture_vm::HostVideo;
use tokio::process::{Child, Command};

pub const PREFERRED_PORT: u16 = 39785;
/// Reports free memory in pieces of 128 KiB and more, soon after it is freed.
pub const KERNEL: &str = "console=ttyAMA0 page_reporting.page_reporting_order=5 \
                          page_reporting.page_reporting_delay_ms=150";
/// More contend with VirGL's rendering in QEMU's main loop.
pub const CPUS_SERVING: u32 = 2;

pub struct Host {
    listener: TcpListener,
    video: HostVideo,
}

impl Host {
    pub async fn start(_kit: &Path) -> anyhow::Result<Self> {
        crate::run::runtime::check_macos_version().await?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        Ok(Self {
            listener,
            video: HostVideo {
                address: SocketAddrV4::new(super::GATEWAY, port),
                encoder_key: super::secret(),
                texture_key: super::secret(),
            },
        })
    }

    pub fn video(&self) -> Option<&HostVideo> {
        Some(&self.video)
    }

    pub fn machine(&self, kit: &Path) -> Command {
        let mut command = Command::new(kit.join("bridge/qemu-system-aarch64"));
        command
            .env("DYLD_LIBRARY_PATH", kit.join("opt/vulkan-loader/lib"))
            .env("VK_DRIVER_FILES", kit.join("kosmic.json"))
            .env("VK_ICD_FILENAMES", kit.join("kosmic.json"))
            .env("APERTURE_TEXTURE_KEY", self.video.texture_key.expose())
            .env("APERTURE_ENCODER_KEY", self.video.encoder_key.expose())
            .args(["-L", "opt/qemu-virgl/share/qemu"])
            .args(["-machine", "virt,accel=hvf", "-display", "cocoa,gl=es"])
            .args([
                "-device",
                "virtio-gpu-gl-pci,venus=on,blob=on,hostmem=1G,blob-alignment=on",
            ])
            // Also when this process is killed.
            .args(["-run-with", "exit-with-parent=on"]);
        // Only a QEMU with our patch gives the pages back.
        if kit.join("hvf-reclaim-v1").is_file() {
            command.args([
                "-device",
                "virtio-balloon-pci,disable-legacy=on,free-page-reporting=on,x-hvf-reclaim=on",
            ]);
        }
        command
    }

    pub fn spawn(&self, mut command: Command) -> io::Result<Child> {
        let socket = self.listener.as_raw_fd();
        command.env("APERTURE_HOST_ENCODER", format!("fd:{socket}"));
        // Safety: fcntl alone, which is allowed between fork and exec. The socket is open
        // until then, and only QEMU inherits it.
        unsafe {
            command.pre_exec(move || match libc::fcntl(socket, libc::F_SETFD, 0) {
                -1 => Err(io::Error::last_os_error()),
                _ => Ok(()),
            });
        }
        command.spawn()
    }

    /// The encoder is a part of QEMU.
    pub async fn encoder_ended(&mut self) -> ExitStatus {
        std::future::pending().await
    }

    pub async fn stop(&mut self) {}
}

/// What QEMU is told about the memory beside its size.
pub fn memory(_mib: u32) -> Vec<String> {
    Vec::new()
}

pub fn create_private_dir(path: &Path) -> io::Result<()> {
    DirBuilder::new().mode(0o700).create(path)
}
