//! QEMU on the Windows Hypervisor Platform, and a helper that encodes with NVENC or Media Foundation.

use std::{
    io,
    net::{Ipv4Addr, SocketAddrV4},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    ptr,
    time::{Duration, Instant},
};

use anyhow::{Context, ensure};
use aperture_vm::{HostVideo, Secret};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    process::{Child, ChildStdin, Command},
    time::timeout,
};
use tracing::warn;
use windows_sys::{
    Win32::{
        Foundation::LocalFree,
        Security::{
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
        },
        Storage::FileSystem::CreateDirectoryW,
        System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        },
    },
    w,
};

pub const PREFERRED_PORT: u16 = 29768;
pub const KERNEL: &str = "console=ttyS0";
pub const CPUS_SERVING: u32 = 4;

const HEALTH_INTERVAL: Duration = Duration::from_secs(3);
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const RESTART_WINDOW: Duration = Duration::from_secs(60);
const MAX_RESTARTS_IN_WINDOW: usize = 5;

pub struct Host {
    job: Job,
    helper_path: Option<PathBuf>,
    encoder: Option<Encoder>,
}

struct Encoder {
    helper: Child,
    // The helper ends when this closes, which `Child::wait` would do to its own.
    _input: ChildStdin,
    video: HostVideo,
}

impl Host {
    pub async fn start(kit: &Path) -> anyhow::Result<Self> {
        let job = Job::new().context("failed to make a job for the VM")?;
        // It comes with the bridge. The guest encodes where a kit has neither.
        let helper = kit.join("host-encoder.exe");
        let (helper_path, encoder) = if helper.is_file() {
            let started = timeout(
                Duration::from_secs(15),
                Encoder::start(&helper, &job, None, super::secret(), super::secret()),
            )
            .await
            .context("the host encoder did not start in time")?;
            (
                Some(helper),
                Some(started.context("failed to start the host encoder")?),
            )
        } else {
            (None, None)
        };
        Ok(Self {
            job,
            helper_path,
            encoder,
        })
    }

    pub fn video(&self) -> Option<&HostVideo> {
        self.encoder.as_ref().map(|encoder| &encoder.video)
    }

    pub fn machine(&self, kit: &Path) -> Command {
        let mut command = Command::new(kit.join("bin/qemu-system-x86_64.exe"));
        command
            .args(["-L", "bin/share", "-bios", "qboot.rom"])
            .args(["-machine", "q35,accel=whpx", "-display", "wgl-headless"])
            .args(["-device", "virtio-vga-gl,blob=on,hostmem=1G"])
            .args([
                "-device",
                "virtio-balloon-pci,disable-legacy=on,free-page-reporting=on",
            ]);
        if let Some(video) = self.video() {
            command.env("APERTURE_TEXTURE_KEY", video.texture_key.expose());
        }
        command
    }

    pub fn spawn(&self, command: Command) -> io::Result<Child> {
        self.job.spawn(command)
    }

    /// Supervises the encoder helper, restarting it on the same port and keys if it exits or
    /// stops responding. Only returns if restarting fails repeatedly.
    pub async fn encoder_ended(&mut self) -> ExitStatus {
        let Some(helper_path) = self.helper_path.clone() else {
            return std::future::pending().await;
        };
        let mut restarts: Vec<Instant> = Vec::new();
        loop {
            let Some(encoder) = &mut self.encoder else {
                return std::future::pending().await;
            };
            let port = encoder.video.address.port();
            let status = loop {
                tokio::select! {
                    result = encoder.helper.wait() => match result {
                        Ok(status) => break status,
                        Err(_) => return std::future::pending().await,
                    },
                    () = tokio::time::sleep(HEALTH_INTERVAL) => {
                        if probe_helper(port).await {
                            continue;
                        }
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        if probe_helper(port).await {
                            continue;
                        }
                        warn!("the host encoder stopped responding on port {port}; restarting");
                        let _ = encoder.helper.kill().await;
                        match encoder.helper.wait().await {
                            Ok(status) => break status,
                            Err(_) => return std::future::pending().await,
                        }
                    }
                }
            };

            let video = encoder.video.clone();
            self.encoder = None;
            loop {
                let now = Instant::now();
                restarts.retain(|t| now.duration_since(*t) < RESTART_WINDOW);
                if restarts.len() >= MAX_RESTARTS_IN_WINDOW {
                    return status;
                }
                restarts.push(now);
                let shift = (restarts.len() - 1).min(3) as u32;
                let delay = Duration::from_millis(200 << shift);
                warn!(
                    "the host encoder ended ({status}); restarting on port {port} in {} ms",
                    delay.as_millis()
                );
                tokio::time::sleep(delay).await;
                let attempt = timeout(
                    Duration::from_secs(15),
                    Encoder::start(
                        &helper_path,
                        &self.job,
                        Some(port),
                        video.encoder_key.clone(),
                        video.texture_key.clone(),
                    ),
                )
                .await;
                match attempt {
                    Ok(Ok(restarted)) => {
                        warn!("the host encoder restarted on port {port}");
                        self.encoder = Some(restarted);
                        break;
                    }
                    Ok(Err(err)) => warn!("failed to restart the host encoder: {err}"),
                    Err(_) => warn!("restarted host encoder did not become ready in time"),
                }
            }
        }
    }

    pub async fn stop(&mut self) {
        if let Some(encoder) = &mut self.encoder {
            let _ = encoder.helper.kill().await;
        }
    }
}

async fn probe_helper(port: u16) -> bool {
    let check = async {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await?;
        // A wrong 64-byte key makes a healthy helper close immediately without touching the GPU.
        stream.write_all(&[0u8; 64]).await?;
        let mut buf = [0u8; 1];
        match stream.read(&mut buf).await {
            Ok(0) => Ok::<bool, io::Error>(true),
            Err(err) if err.kind() == io::ErrorKind::ConnectionReset => Ok(true),
            Ok(_) => Ok(false),
            Err(err) => Err(err),
        }
    };
    matches!(timeout(PROBE_TIMEOUT, check).await, Ok(Ok(true)))
}

impl Encoder {
    async fn start(
        helper: &Path,
        job: &Job,
        port: Option<u16>,
        encoder_key: Secret,
        texture_key: Secret,
    ) -> anyhow::Result<Self> {
        let mut command = Command::new(helper);
        if let Some(port) = port {
            command.args(["--port", &port.to_string()]);
        }
        command
            .env("APERTURE_TEXTURE_KEY", texture_key.expose())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true);
        let mut helper = job.spawn(command)?;
        let mut input = helper.stdin.take().context("it has no input")?;
        input.write_all(encoder_key.expose().as_bytes()).await?;
        let output = helper.stdout.take().context("it has no output")?;
        let mut line = String::new();
        BufReader::new(output.take(8)).read_line(&mut line).await?;
        let bound: u16 = line.trim_end().parse().context("it said no port")?;
        ensure!(bound != 0 && line.ends_with('\n'), "it said no port");
        if let Some(expected) = port {
            ensure!(
                bound == expected,
                "helper bound port {bound}, expected {expected}"
            );
        }
        Ok(Self {
            helper,
            _input: input,
            video: HostVideo {
                address: SocketAddrV4::new(super::GATEWAY, bound),
                encoder_key,
                texture_key,
            },
        })
    }
}

/// Ends its processes when its one handle closes, which Windows does for a process that is
/// killed as well.
struct Job(OwnedHandle);

impl Job {
    fn new() -> io::Result<Self> {
        // Safety: neither attributes nor a name; the handle is checked and is this one's.
        let job = unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            Self(OwnedHandle::from_raw_handle(job))
        };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // Safety: the structure this class of information takes, with its size.
        done(unsafe {
            SetInformationJobObject(
                job.0.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )
        })?;
        Ok(job)
    }

    fn spawn(&self, mut command: Command) -> io::Result<Child> {
        let child = command.spawn()?;
        let process = child
            .raw_handle()
            .ok_or_else(|| io::Error::other("the process ended at once"))?;
        // Safety: both handles are open.
        done(unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process) })?;
        Ok(child)
    }
}

/// Upstream QEMU does not pin guest RAM on WHPX, so plain `-m` needs no extra regions.
pub fn memory(_mib: u32) -> Vec<String> {
    Vec::new()
}

/// Gives the directory and all in it to its owner alone, whatever the one it is in allows.
pub fn create_private_dir(path: &Path) -> io::Result<()> {
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut owner_alone: PSECURITY_DESCRIPTOR = ptr::null_mut();
    // Safety: both strings end with a zero, and the descriptor is freed once it was used.
    unsafe {
        done(ConvertStringSecurityDescriptorToSecurityDescriptorW(
            w!("D:P(A;OICI;FA;;;OW)"),
            SDDL_REVISION_1,
            &mut owner_alone,
            ptr::null_mut(),
        ))?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: owner_alone,
            bInheritHandle: 0,
        };
        let created = done(CreateDirectoryW(path.as_ptr(), &attributes));
        LocalFree(owner_alone);
        created
    }
}

fn done(result: i32) -> io::Result<()> {
    match result {
        0 => Err(io::Error::last_os_error()),
        _ => Ok(()),
    }
}
