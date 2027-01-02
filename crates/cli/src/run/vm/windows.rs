//! QEMU on the Windows Hypervisor Platform, and a helper that encodes with NVENC or Media Foundation.

use std::{
    io,
    net::SocketAddrV4,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    process::{ExitStatus, Stdio},
    ptr,
    time::Duration,
};

use anyhow::{Context, ensure};
use aperture_vm::HostVideo;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    time::timeout,
};
use windows_sys::{
    Win32::{
        Foundation::{INVALID_HANDLE_VALUE, LocalFree},
        Security::{
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
        },
        Storage::FileSystem::CreateDirectoryW,
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First,
                Thread32Next,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject,
            },
            Threading::{CREATE_SUSPENDED, OpenThread, ResumeThread, THREAD_SUSPEND_RESUME},
        },
    },
    w,
};

pub const PREFERRED_PORT: u16 = 29768;
pub const KERNEL: &str = "console=ttyS0 numa=off";
pub const CPUS_SERVING: u32 = 4;

pub struct Host {
    job: Job,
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
        let encoder = if helper.is_file() {
            let started = timeout(Duration::from_secs(15), Encoder::start(&helper, &job))
                .await
                .context("the host encoder did not start in time")?;
            Some(started.context("failed to start the host encoder")?)
        } else {
            None
        };
        Ok(Self { job, encoder })
    }

    pub fn video(&self) -> Option<&HostVideo> {
        self.encoder.as_ref().map(|encoder| &encoder.video)
    }

    pub fn machine(&self, kit: &Path) -> Command {
        let mut command = Command::new(kit.join("bin/qemu-system-x86_64.exe"));
        command
            .env("OMARCHY_SDL_HOLD_WINDOWS_MS", "86400000")
            .env("SDL_GRAB_KEYBOARD", "0")
            .args(["-L", "bin/share", "-bios", "qboot.rom"])
            .args(["-machine", "q35,accel=whpx", "-display", "sdl,gl=on"])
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

    pub async fn encoder_ended(&mut self) -> ExitStatus {
        if let Some(encoder) = &mut self.encoder
            && let Ok(status) = encoder.helper.wait().await
        {
            return status;
        }
        std::future::pending().await
    }

    pub async fn stop(&mut self) {
        if let Some(encoder) = &mut self.encoder {
            let _ = encoder.helper.kill().await;
        }
    }
}

impl Encoder {
    async fn start(helper: &Path, job: &Job) -> anyhow::Result<Self> {
        let (encoder_key, texture_key) = (super::secret(), super::secret());
        let mut command = Command::new(helper);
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
        let port = line.trim_end().parse().context("it said no port")?;
        ensure!(port != 0 && line.ends_with('\n'), "it said no port");
        Ok(Self {
            helper,
            _input: input,
            video: HostVideo {
                address: SocketAddrV4::new(super::GATEWAY, port),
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
        // Start suspended so no code runs or spawns grandchildren before the process joins the job.
        command.creation_flags(CREATE_SUSPENDED);
        command.kill_on_drop(true);
        let mut child = command.spawn()?;
        let attached = (|| -> io::Result<()> {
            let pid = child
                .id()
                .ok_or_else(|| io::Error::other("the process ended at once"))?;
            let process = child
                .raw_handle()
                .ok_or_else(|| io::Error::other("the process ended at once"))?;
            // Safety: both handles are open while `self` and `child` live.
            done(unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process) })?;
            resume_process(pid)
        })();
        if let Err(err) = attached {
            let _ = child.start_kill();
            return Err(err);
        }
        Ok(child)
    }
}

fn resume_process(pid: u32) -> io::Result<()> {
    // Safety: snapshot handle is checked against INVALID_HANDLE_VALUE and owned until drop.
    let snapshot = unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        OwnedHandle::from_raw_handle(handle)
    };
    let mut entry = THREADENTRY32 {
        dwSize: size_of::<THREADENTRY32>() as u32,
        ..Default::default()
    };
    let mut resumed = false;
    // Safety: entry.dwSize is initialized and snapshot is a valid handle.
    let mut has_next = unsafe { Thread32First(snapshot.as_raw_handle(), &raw mut entry) } != 0;
    while has_next {
        if entry.th32OwnerProcessID == pid {
            // Safety: OpenThread and ResumeThread operate on our suspended child's thread.
            let thread = unsafe {
                let handle = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                if handle.is_null() {
                    return Err(io::Error::last_os_error());
                }
                OwnedHandle::from_raw_handle(handle)
            };
            if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
                return Err(io::Error::last_os_error());
            }
            resumed = true;
        }
        has_next = unsafe { Thread32Next(snapshot.as_raw_handle(), &raw mut entry) } != 0;
    }
    if !resumed {
        return Err(io::Error::other("suspended child has no thread to resume"));
    }
    Ok(())
}

/// This QEMU pins every region of 256 MiB or more, and then all of it is resident from the
/// start. Smaller ones come and go with their use. Only NUMA nodes divide the memory, which
/// the guest is told to ignore.
pub fn memory(mib: u32) -> Vec<String> {
    const REGION: u32 = 192;
    let mut options = Vec::new();
    for (node, start) in (0..mib).step_by(REGION as usize).enumerate() {
        let size = REGION.min(mib - start);
        options.extend([
            "-object".to_owned(),
            format!("memory-backend-ram,id=ram{node},size={size}M"),
            "-numa".to_owned(),
            format!("node,memdev=ram{node}"),
        ]);
    }
    options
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
