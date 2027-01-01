//! A local QEMU kit. The session, its browser and its profile live only in the guest.

use std::{
    fs::{self, File},
    io::Write,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{ExitCode, Stdio},
    time::Duration,
};

use anyhow::{Context, ensure};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    time::timeout,
};
use tracing::warn;

use super::Run;

mod pool;

pub(super) use pool::validate;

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

const PREFERRED_PORT: u16 = if cfg!(windows) { 29768 } else { 39785 };

struct Session {
    port: u16,
    auth: String,
    shared: Option<String>,
}

impl Session {
    fn reserve(kit: &Path, shared: bool) -> anyhow::Result<(Self, TcpListener)> {
        let preferred = (Ipv4Addr::LOCALHOST, PREFERRED_PORT);
        let listener = match TcpListener::bind(preferred) {
            Ok(socket) if !kit.join(format!("auth-{PREFERRED_PORT}.raw")).exists() => socket,
            Ok(_) | Err(_) => TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?,
        };
        let port = listener.local_addr()?.port();
        let session = Self {
            port,
            auth: format!("auth-{port}.raw"),
            shared: shared.then(|| format!("frames-{port}.raw")),
        };
        Ok((session, listener))
    }
}

struct Scratch(PathBuf);

impl Scratch {
    fn create(path: PathBuf, size: u64) -> anyhow::Result<(Self, File)> {
        let mut options = File::options();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(&path).with_context(|| {
            format!(
                "cannot create {}; is the VM already running?",
                path.display()
            )
        })?;
        let disk = Self(path);
        file.set_len(size)?;
        Ok((disk, file))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Err(err) = fs::remove_file(&self.0) {
            warn!(path = %self.0.display(), "remove this private file manually: {err}");
        }
    }
}

fn secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

struct Encoder {
    child: Child,
    // EOF on this pipe tells the helper its parent is gone. Child::wait closes stdin.
    _input: ChildStdin,
    port: u16,
}

async fn encoder(
    kit: &Path,
    shared: Option<&str>,
    key: &str,
    bridge: Option<&str>,
) -> anyhow::Result<Encoder> {
    let mut command =
        Command::new(kit.join(format!("host-encoder{}", std::env::consts::EXE_SUFFIX)));
    clear_encoder_env(&mut command);
    if let Some(namespace) = bridge {
        command.env("APERTURE_BRIDGE_KEY", namespace);
    }
    if let Some(file) = shared {
        command.arg(file);
    }
    let mut child = command
        .current_dir(kit)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("failed to start the host encoder")?;
    let mut input = child.stdin.take().context("missing encoder input")?;
    input.write_all(key.as_bytes()).await?;
    let output = child.stdout.take().context("missing encoder output")?;
    let mut line = String::new();
    BufReader::new(output.take(8)).read_line(&mut line).await?;
    let port = line
        .trim_end()
        .parse::<u16>()
        .context("expected an encoder port")?;
    ensure!(port != 0 && line.ends_with('\n'), "invalid encoder port");
    Ok(Encoder {
        child,
        _input: input,
        port,
    })
}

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

fn qemu(
    kit: &Path,
    guest: &Guest,
    run: &Run,
    session: &Session,
    bridge: Option<&str>,
    embedded: Option<(TcpListener, &str)>,
) -> anyhow::Result<Child> {
    let port = session.port;
    let memory = run
        .vm_memory
        .unwrap_or(if run.gpu_frames { 2048 } else { 4096 });
    let cpus = run.vm_cpus.unwrap_or(if run.gpu_frames { 2 } else { 4 });
    let mut command = machine(kit, run.gpu_frames, session.shared.as_deref());
    debug_assert_eq!(embedded.is_some(), !cfg!(windows) && run.gpu_frames);
    command.args(["-append", console()]);
    configure(&mut command, kit, guest, session)?;
    command
        .args(["-smp", &cpus.to_string(), "-m"])
        .arg(if run.shared_frames {
            "4096M,slots=1,maxmem=5G".to_owned()
        } else {
            memory.to_string()
        });
    command.arg("-serial").arg(format!("file:guest-{port}.log"));
    network(&mut command, 0, port);
    if let Some(namespace) = bridge {
        command.env("APERTURE_BRIDGE_KEY", namespace);
    }
    #[cfg(unix)]
    if let Some((listener, key)) = embedded {
        command
            .stdin(std::os::fd::OwnedFd::from(listener))
            .env("APERTURE_HOST_ENCODER", "stdin")
            .env("APERTURE_ENCODER_KEY", key);
    }
    command.spawn().context("failed to start QEMU")
}

fn network(command: &mut Command, index: usize, port: u16) {
    command
        .arg("-device")
        .arg(format!("virtio-net-pci,netdev=net{index},romfile="))
        .arg("-netdev")
        .arg(format!(
            "user,id=net{index},hostfwd=tcp:127.0.0.1:{port}-:7900"
        ));
}

fn console() -> &'static str {
    if cfg!(windows) {
        "console=ttyS0 loglevel=4 panic=1"
    } else {
        "console=ttyAMA0 quiet panic=1"
    }
}

fn machine(kit: &Path, textures: bool, shared: Option<&str>) -> Command {
    if cfg!(windows) {
        let mut command = Command::new(kit.join("bin/qemu-system-x86_64.exe"));
        command
            .env("OMARCHY_SDL_HOLD_WINDOWS_MS", "86400000")
            .env("SDL_GRAB_KEYBOARD", "0")
            .args(["-L", "bin/share", "-machine", "q35,accel=whpx"])
            .args([
                "-device",
                "virtio-vga-gl,blob=on,hostmem=1G",
                "-display",
                "sdl,gl=on",
            ]);
        if textures {
            command.args(["-bios", "qboot.rom"]);
        }
        command
    } else {
        let binary = if textures {
            "bridge/qemu-system-aarch64"
        } else {
            "opt/qemu-virgl/bin/qemu-system-aarch64"
        };
        let mut command = Command::new(kit.join(binary));
        command
            .env("DYLD_LIBRARY_PATH", kit.join("opt/vulkan-loader/lib"))
            .env("VK_DRIVER_FILES", kit.join("kosmic.json"))
            .env("VK_ICD_FILENAMES", kit.join("kosmic.json"))
            .args(["-L", "opt/qemu-virgl/share/qemu", "-display", "cocoa,gl=es"])
            .args([
                "-device",
                "virtio-gpu-gl-pci,venus=on,blob=on,hostmem=1G,blob-alignment=on",
            ]);
        if let Some(shared) = shared {
            command
                .args(["-machine", "virt,accel=hvf,nvdimm=on"])
                .arg("-object")
                .arg(format!(
                    "memory-backend-file,id=buf,mem-path={shared},size=64M,share=on"
                ))
                .args(["-device", "nvdimm,memdev=buf,addr=0x140000000"]);
        } else {
            command.args(["-machine", "virt,accel=hvf"]);
        }
        command
    }
}

fn clear_encoder_env(command: &mut Command) {
    command.env_remove("APERTURE_HOST_ENCODER");
    for key in ["APERTURE_ENCODER_KEY", "APERTURE_BRIDGE_KEY"] {
        command
            .env_remove(key)
            .env_remove(format!("{key}_2"))
            .env_remove(format!("{key}_3"));
    }
}

fn configure(
    command: &mut Command,
    kit: &Path,
    guest: &Guest,
    session: &Session,
) -> anyhow::Result<()> {
    clear_encoder_env(command);
    command
        .stdin(Stdio::null())
        .current_dir(kit)
        .kill_on_drop(true)
        .args([
            "-name",
            "Aperture-GPU",
            "-no-reboot",
            "-nodefaults",
            "-cpu",
            "host",
        ])
        .arg("-kernel")
        .arg(guest.boot.join("kernel"))
        .arg("-initrd")
        .arg(guest.boot.join("initrd"));
    let drives = [
        guest.session.as_path(),
        guest.mesa.as_path(),
        Path::new(&session.auth),
    ];
    for (id, file) in drives
        .into_iter()
        .chain(guest.runner.as_deref())
        .enumerate()
    {
        let id = format!("disk{id}");
        command
            .arg("-drive")
            .arg(format!(
                "file={},format=raw,if=none,id={id},readonly=on",
                file.to_str()
                    .context("invalid VM disk path")?
                    .replace(',', ",,")
            ))
            .arg("-device")
            .arg(format!("virtio-blk-pci,drive={id}"));
    }
    Ok(())
}

async fn session(vm: &mut Child, port: u16, token: &str, run: &Run) -> anyhow::Result<ExitCode> {
    let url = format!("http://127.0.0.1:{port}");
    // QEMU may accept a forwarded connection before Linux has brought up its network.
    timeout(
        Duration::from_secs(60),
        super::ready(
            vm,
            &url,
            token,
            Duration::from_millis(750),
            Duration::from_millis(30),
        ),
    )
    .await
    .with_context(|| format!("VM startup timed out; see guest-{port}.log"))??;
    let tab = if run.demo {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()?
            .post(format!("{url}/targets"))
            .bearer_auth(token)
            .json(&serde_json::json!({"url": "http://127.0.0.2:8081/"}))
            .send()
            .await?
            .error_for_status()?;
        2
    } else {
        1
    };
    let viewer = format!("{url}/?pixels=frames&tab={tab}");
    writeln!(std::io::stdout().lock(), "{viewer}")?;
    if !run.no_open {
        super::open(&format!("{viewer}&token={token}"));
    }
    Ok(super::code(vm.wait().await?))
}

pub(super) async fn run(kit: &Path, guest: &Guest, run: &Run) -> anyhow::Result<ExitCode> {
    ensure!(
        cfg!(any(
            all(windows, target_arch = "x86_64"),
            all(target_os = "macos", target_arch = "aarch64")
        )),
        "--vm requires Windows x64 or Apple Silicon"
    );
    ensure!(
        !run.shared_frames || cfg!(target_os = "macos"),
        "--shared-frames requires Apple Silicon"
    );
    ensure!(
        !run.shared_frames || run.vm_memory.is_none(),
        "--shared-frames requires the default memory layout"
    );
    let kit = std::path::absolute(kit)?;
    if let Some(count) = run.vm_pool {
        ensure!(run.gpu_frames, "--vm-pool requires GPU texture encoding");
        return pool::run(&kit, guest, run, usize::from(count)).await;
    }
    let interrupt = interrupted();
    tokio::pin!(interrupt);
    let mut vm = tokio::select! {
        biased;
        () = &mut interrupt => return Ok(ExitCode::SUCCESS),
        result = start(&kit, guest, run) => result?,
    };
    let result = tokio::select! {
        biased;
        () = &mut interrupt => Ok(ExitCode::SUCCESS),
        result = session(&mut vm.child, vm.port, &vm.token, run) => result,
        result = monitor(&mut vm.encoder) => result,
    };
    let _ = vm.child.kill().await;
    if let Some(mut encoder) = vm.encoder {
        let _ = encoder.child.kill().await;
    }
    result
}

async fn monitor(helper: &mut Option<Encoder>) -> anyhow::Result<ExitCode> {
    match helper {
        Some(encoder) => anyhow::bail!("host encoder exited: {}", encoder.child.wait().await?),
        None => std::future::pending().await,
    }
}

struct Vm {
    port: u16,
    child: Child,
    encoder: Option<Encoder>,
    token: String,
    _auth: Scratch,
    _shared: Option<Scratch>,
}

async fn start(kit: &Path, guest: &Guest, run: &Run) -> anyhow::Result<Vm> {
    let (session, reservation) = Session::reserve(kit, run.shared_frames)?;
    let (auth, mut file) = Scratch::create(kit.join(&session.auth), 4096)?;
    let shared = if let Some(name) = &session.shared {
        Some(Scratch::create(kit.join(name), 64 << 20)?.0)
    } else {
        None
    };
    let key = secret();
    let bridge = run.gpu_frames.then(secret);
    let embedded = if cfg!(target_os = "macos") && run.gpu_frames {
        Some(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?)
    } else {
        None
    };
    let helper = if run.host_encode && embedded.is_none() {
        let start = encoder(kit, session.shared.as_deref(), &key, bridge.as_deref());
        Some(
            timeout(Duration::from_secs(15), start)
                .await
                .context("host encoder startup timed out")??,
        )
    } else {
        None
    };
    let token = secret();
    let port = match &embedded {
        Some(listener) => listener.local_addr()?.port(),
        None => helper.as_ref().map_or(0, |encoder| encoder.port),
    };
    write!(file, "{token}{port:05}{key}")?;
    if let Some(namespace) = &bridge {
        file.write_all(namespace.as_bytes())?;
    }
    drop(file);
    drop(reservation);
    Ok(Vm {
        port: session.port,
        child: qemu(
            kit,
            guest,
            run,
            &session,
            bridge.as_deref(),
            embedded.map(|socket| (socket, key.as_str())),
        )?,
        encoder: helper,
        token,
        _auth: auth,
        _shared: shared,
    })
}
