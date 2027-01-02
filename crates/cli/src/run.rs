//! Runs a session on this machine: directly on Linux, in a container, or in a local VM.

mod runtime;
mod vm;

use std::{
    io::IsTerminal,
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};

use anyhow::Context;
use tokio::process::{Child, Command};
use tracing::{info, warn};

use crate::{
    Engine,
    tunnel::{self, Routes, Target},
};

const IMAGE: &str = "ghcr.io/tarik02/aperture-session";
const RUNTIMES: &[&str] = &["podman", "docker", "container"];

/// Runs a session on this machine and opens it, until interrupted.
#[derive(clap::Args)]
pub struct Run {
    #[command(flatten)]
    session: SessionArgs,
    /// The release that runs the session, or `nightly`. This program's own by default.
    #[arg(long, value_name = "VERSION")]
    runner_version: Option<String>,
    #[command(flatten)]
    vm: VmArgs,
    #[command(flatten)]
    container: ContainerArgs,
    /// Print the workbench's address, with its token, and open no browser.
    #[arg(long)]
    no_open: bool,
}

#[derive(clap::Args)]
struct SessionArgs {
    /// Browser to use. Defaults to Chromium.
    #[arg(long, env = "APERTURE_ENGINE", value_enum)]
    engine: Option<Engine>,
    /// Attach a tunnel to the session as well: what its browser connects to `via: local`
    /// is reached from this machine.
    #[arg(long)]
    tunnel: bool,
    #[command(flatten)]
    routes: Routes,
    /// Turns on something the session offers, as `aperture-runner serve --feature` takes
    /// it: `sound`, `uploads`, `downloads`, `recordings`, `clipboard`, `mcp`, `cdp`,
    /// `tunnel`. May be repeated.
    #[arg(long = "feature", value_delimiter = ',')]
    features: Vec<String>,
    /// The session's directory, kept from one run to the next. In a container a volume's
    /// name or a directory. Kept separately for each browser by default.
    #[arg(long)]
    data: Option<String>,
}

impl SessionArgs {
    fn custom_for_vm(&self) -> bool {
        !matches!(self.engine, None | Some(Engine::Chromium))
            || self.tunnel
            || !self.routes.routes.is_empty()
            || !self.features.is_empty()
            || self.data.is_some()
    }
}

#[derive(clap::Args)]
struct ContainerArgs {
    /// Run the session in a container where it could run here as well. Always so on
    /// macOS and Windows.
    #[arg(long)]
    container: bool,
    /// The container runtime: `podman`, `docker` or `container`. The first of them there
    /// is by default.
    #[arg(long)]
    runtime: Option<String>,
    /// The session's image. `ghcr.io/tarik02/aperture-session` of the release by default.
    #[arg(long)]
    image: Option<String>,
    /// Draw the session on this machine's GPU, in a container: NVIDIA's GPUs where the
    /// container runtime is told of them (CDI), Intel's and AMD's through `/dev/dri`
    /// otherwise.
    #[arg(long)]
    gpu: bool,
    /// The GPU to draw on, as podman's and Docker's `--device` take it, in place of what
    /// `--gpu` picks: `nvidia.com/gpu=0`, `/dev/dri/renderD129`. May be repeated; implies
    /// `--gpu`.
    #[arg(long = "device", value_name = "DEVICE")]
    devices: Vec<String>,
    /// Let the browser's sandbox share the container's `/proc` rather than mount one of its
    /// own, which a container with something mounted over its `/proc` cannot: one given
    /// NVIDIA's GPU by a CDI spec with the `disable-device-node-modification` hook. The
    /// browser then sees the container's other processes. Implies a container.
    #[arg(long)]
    shared_proc: bool,
}

impl ContainerArgs {
    fn requested(&self) -> bool {
        self.container
            || self.runtime.is_some()
            || self.image.is_some()
            || self.gpu
            || !self.devices.is_empty()
            || self.shared_proc
    }
}

#[derive(clap::Args)]
struct VmArgs {
    /// Run in a local GPU-backed Linux VM (Windows x64 and Apple Silicon).
    #[arg(long)]
    vm: bool,
    /// Use local VM files from this directory instead of downloading a release.
    #[arg(long, value_name = "DIR", requires = "vm")]
    vm_files: Option<PathBuf>,
    /// Serve the VM's executor instead of one session: prints JSON with its URL and token,
    /// and runs until stdin closes. Takes a pipe, not a terminal.
    #[arg(long, requires = "vm")]
    vm_serve: bool,
    /// The VM's memory in MiB. 2048 by default, and 3072 with `--vm-serve`.
    #[arg(long, value_name = "MIB", requires = "vm", value_parser = clap::value_parser!(u32).range(512..=16384))]
    vm_memory: Option<u32>,
    /// The VM's virtual processors.
    #[arg(long, value_name = "N", requires = "vm", value_parser = clap::value_parser!(u32).range(1..=32))]
    vm_cpus: Option<u32>,
}

struct SessionConfig {
    engine: Option<Engine>,
    tunnel: bool,
    routes: Routes,
    features: Vec<String>,
    data: Option<String>,
}

impl SessionConfig {
    fn from_args(args: SessionArgs) -> Self {
        let tunnel = args.tunnel || !args.routes.routes.is_empty();
        let mut features = args.features;
        if tunnel && !features.iter().any(|feature| feature == "tunnel") {
            features.push("tunnel".to_owned());
        }
        Self {
            engine: args.engine,
            tunnel,
            routes: args.routes,
            features,
            data: args.data,
        }
    }

    fn session_name(&self) -> String {
        match self.engine {
            None | Some(Engine::Chromium) => "session".to_owned(),
            Some(engine) => format!("session-{}", engine.name()),
        }
    }
}

#[cfg(target_os = "linux")]
struct LocalRun {
    session: SessionConfig,
    runner_version: Option<String>,
    open_browser: bool,
}

struct ContainerRun {
    session: SessionConfig,
    container: ContainerArgs,
    runner_version: Option<String>,
    open_browser: bool,
}

enum Placement {
    #[cfg(target_os = "linux")]
    Local(LocalRun),
    Container(ContainerRun),
    Vm(vm::Options),
}

impl Placement {
    fn from_run(run: Run, stdout_is_terminal: bool) -> anyhow::Result<Self> {
        if run.vm.vm {
            anyhow::ensure!(
                !run.container.requested(),
                "--vm cannot be used with container options (--container, --runtime, --image, --gpu, --device, --shared-proc)"
            );
            anyhow::ensure!(
                !run.session.custom_for_vm(),
                "--vm runs Chromium with a temporary profile and fixed features; it cannot be used with --engine, --tunnel, --route, --feature or --data"
            );
            let source = match (run.vm.vm_files, run.runner_version) {
                (Some(_), Some(_)) => {
                    anyhow::bail!("--vm-files cannot be combined with --runner-version");
                }
                (Some(dir), None) => vm::Source::Local(dir),
                (None, version) => vm::Source::Release { version },
            };
            let mode = match (run.vm.vm_serve, run.no_open) {
                (true, true) => anyhow::bail!("--vm-serve cannot be combined with --no-open"),
                (true, false) => {
                    anyhow::ensure!(
                        !stdout_is_terminal,
                        "--vm-serve prints a credential: give it a private pipe, not a terminal"
                    );
                    vm::Mode::Serve
                }
                (false, no_open) => vm::Mode::Session {
                    open_browser: !no_open,
                },
            };
            return Ok(Self::Vm(vm::Options {
                source,
                mode,
                memory_mib: run.vm.vm_memory,
                cpus: run.vm.vm_cpus,
            }));
        }

        let session = SessionConfig::from_args(run.session);
        let open_browser = !run.no_open;
        // The downloaded runner takes no GPU: its drivers would come from the host against a different libc.
        let in_container = !cfg!(target_os = "linux") || run.container.requested();
        match in_container {
            #[cfg(target_os = "linux")]
            false => Ok(Self::Local(LocalRun {
                session,
                runner_version: run.runner_version,
                open_browser,
            })),
            _ => Ok(Self::Container(ContainerRun {
                session,
                container: run.container,
                runner_version: run.runner_version,
                open_browser,
            })),
        }
    }
}

/// A session that was started, until it ends.
struct Started {
    child: Child,
    /// Where it is served, `host:port`.
    address: String,
    token: String,
    stop: Stop,
}

/// How a session is asked to stop.
enum Stop {
    /// Its processes, which are a group of their own.
    #[cfg(target_os = "linux")]
    Group,
    /// Its container.
    Container { runtime: String, name: String },
}

impl Started {
    async fn stop(&mut self) -> anyhow::Result<std::process::ExitStatus> {
        match &self.stop {
            #[cfg(target_os = "linux")]
            Stop::Group => stop_group(&mut self.child).await,
            Stop::Container { runtime, name } => {
                let mut command = Command::new(runtime);
                command.arg("stop");
                if runtime_kind(runtime) != "container" {
                    command.args(["--time", "30"]);
                }
                let stopped = command.arg(name).status().await;
                let failed = match stopped {
                    Ok(status) => !status.success(),
                    Err(err) => {
                        warn!("failed to stop the container {name}: {err}");
                        true
                    }
                };
                if failed {
                    // Ctrl-C during image pull before the container exists leaves no named
                    // container to stop; terminate the runtime CLI so waiting does not hang.
                    let _ = self.child.start_kill();
                }
                Ok(self.child.wait().await?)
            }
        }
    }
}

/// Stops a runner process group cleanly with SIGTERM, escalating to SIGKILL on a second
/// interrupt or after the shutdown grace period.
#[cfg(target_os = "linux")]
async fn stop_group(child: &mut Child) -> anyhow::Result<std::process::ExitStatus> {
    if let Some(pid) = child.id() {
        // SAFETY: a signal to the group the child leads, which nothing else is in.
        unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGTERM) };
    }
    let escalate = tokio::select! {
        status = child.wait() => return Ok(status?),
        () = interrupted() => true,
        () = tokio::time::sleep(Duration::from_secs(30)) => true,
    };
    if escalate && let Some(pid) = child.id() {
        // SAFETY: force-stop the same process group if it did not exit in time.
        unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
    }
    Ok(child.wait().await?)
}

pub async fn run(run: Run) -> anyhow::Result<ExitCode> {
    let (session, open_browser, mut started) =
        match Placement::from_run(run, std::io::stdout().is_terminal())? {
            Placement::Vm(options) => return vm::launch(options).await,
            #[cfg(target_os = "linux")]
            Placement::Local(run) => match local(&run).await? {
                Some(started) => (run.session, run.open_browser, started),
                None => return Ok(ExitCode::SUCCESS),
            },
            Placement::Container(run) => {
                let started = container(&run).await?;
                (run.session, run.open_browser, started)
            }
        };
    let url = format!("http://{}", started.address);

    let ready = tokio::select! {
        ready = ready(&mut started.child, &url, &started.token) => ready,
        () = interrupted() => return Ok(code(started.stop().await?)),
    };
    if let Err(err) = ready {
        let _ = started.stop().await;
        return Err(err);
    }
    let workbench = format!("{url}/?token={}", started.token);
    info!("the session is up");
    println!("{workbench}");
    if open_browser {
        open(&workbench);
    }

    let target = Target::Endpoint {
        url: format!("{}/tunnel", tunnel::websocket(&url)),
        token: started.token.clone(),
    };
    let attached = async {
        match session.tunnel {
            true => tunnel::attach(&target, &session.routes.routes, std::future::pending()).await,
            false => std::future::pending().await,
        }
    };
    tokio::select! {
        status = started.child.wait() => Ok(code(status?)),
        () = interrupted() => Ok(code(started.stop().await?)),
        attached = attached => {
            let _ = started.stop().await;
            attached.map(|()| ExitCode::FAILURE)
        }
    }
}

async fn interrupted() {
    let _ = tokio::signal::ctrl_c().await;
}

fn code(status: std::process::ExitStatus) -> ExitCode {
    match status.code() {
        Some(0) => ExitCode::SUCCESS,
        Some(code) => ExitCode::from(u8::try_from(code).unwrap_or(1)),
        None => ExitCode::FAILURE,
    }
}

/// Waits until the session answers, for as long as it runs.
async fn ready(child: &mut Child, url: &str, token: &str) -> anyhow::Result<()> {
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()?;
    loop {
        if let Some(status) = child.try_wait()? {
            anyhow::bail!("the session ended before it was up: {status}");
        }
        let answer = http
            .get(format!("{url}/targets"))
            .bearer_auth(token)
            .send()
            .await;
        if let Ok(answer) = answer {
            let status = answer.status();
            if status.is_success() {
                return Ok(());
            }
            if status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN
            {
                anyhow::bail!("the session refused its token: {status}");
            }
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// The release's runner, downloaded into the cache, serving a session at a port the
/// system chooses.
#[cfg(target_os = "linux")]
async fn local(run: &LocalRun) -> anyhow::Result<Option<Started>> {
    let client = aperture_release::client()?;
    let asked = run
        .runner_version
        .as_deref()
        .unwrap_or(aperture_release::VERSION);
    let version = tokio::select! {
        version = aperture_release::resolve(&client, asked) => version?,
        () = interrupted() => return Ok(None),
    };
    let bundle = aperture_release::cache_dir()?.join("runner").join(&version);
    let name = format!(
        "aperture-runner-{version}-linux-{}.tar.zst",
        aperture_release::arch()?
    );
    tokio::select! {
        unpacked = aperture_release::unpack(&client, &version, &name, &bundle) => unpacked?,
        () = interrupted() => return Ok(None),
    }

    let data = match &run.session.data {
        Some(data) => std::path::absolute(data)?,
        None => data_dir()?.join(run.session.session_name()),
    };
    std::fs::create_dir_all(&data).with_context(|| format!("failed to make {}", data.display()))?;
    let address_file = data.join("address");
    match std::fs::remove_file(&address_file) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err).context("failed to remove where an earlier run listened"),
    }
    let mut command = Command::new(bundle.join("bin/aperture-runner"));
    // The downloaded runner mounts its own store, not the dev shell's.
    for name in [
        "APERTURE_CHROMIUM",
        "APERTURE_FIREFOX",
        "APERTURE_WEBKIT",
        "APERTURE_CERTUTIL",
        "APERTURE_BWRAP",
        "APERTURE_PASTA",
        "APERTURE_FFMPEG",
        "APERTURE_CURSOR_THEME",
        "APERTURE_GST_PLUGIN_PATH",
    ] {
        if std::env::var_os(name).is_some_and(|path| Path::new(&path).starts_with("/nix/store")) {
            command.env_remove(name);
        }
    }
    command
        .arg("serve")
        .arg("--data")
        .arg(&data)
        .args(["--listen", "127.0.0.1:0"]);
    if let Some(engine) = run.session.engine {
        command.args(["--engine", engine.name()]);
    }
    for feature in &run.session.features {
        command.arg("--feature").arg(feature);
    }
    // Interrupted, this asks the session to stop, which takes it a moment.
    command.process_group(0);
    let mut child = command.spawn().context("failed to start the runner")?;
    info!(data = %data.display(), "starting the session");

    let read = |path: &Path| {
        std::fs::read_to_string(path)
            .ok()
            .map(|read| read.trim().to_owned())
            .filter(|read| !read.is_empty())
    };
    let address = loop {
        if let Some(address) = read(&address_file) {
            break address;
        }
        if let Some(status) = child.try_wait()? {
            anyhow::bail!("the runner ended: {status}");
        }
        tokio::select! {
            () = tokio::time::sleep(Duration::from_millis(200)) => {}
            () = interrupted() => {
                let _ = stop_group(&mut child).await;
                return Ok(None);
            }
        }
    };
    let Some(token) = read(&data.join("token")) else {
        let _ = stop_group(&mut child).await;
        anyhow::bail!("the runner wrote no token");
    };
    Ok(Some(Started {
        child,
        address,
        token,
        stop: Stop::Group,
    }))
}

/// The image tag on GHCR for `version`: nightlies are tagged `nightly-<sha>` rather than
/// their full `0.0.0-nightly.<run>.<sha>` version.
fn image_tag(version: &str) -> String {
    let version = version.trim_start_matches('v');
    if let Some(rest) = version.strip_prefix("0.0.0-nightly.")
        && let Some((_, sha)) = rest.rsplit_once('.')
    {
        return format!("nightly-{sha}");
    }
    version.to_owned()
}

/// The session's image in a container, published on this machine's loopback.
async fn container(run: &ContainerRun) -> anyhow::Result<Started> {
    let runtime = match &run.container.runtime {
        Some(runtime) => runtime.clone(),
        None => found_runtime().await?,
    };
    let kind = runtime_kind(&runtime);
    let image = match (&run.container.image, run.runner_version.as_deref()) {
        (Some(image), _) => image.clone(),
        (None, None) => format!("{IMAGE}:{}", image_tag(env!("CARGO_PKG_VERSION"))),
        (None, Some(version)) => format!("{IMAGE}:{}", image_tag(version)),
    };

    // The token is made here, so that it is known here: the image has no shell to read the
    // one a session makes with.
    let secrets = data_dir()?.join("container");
    std::fs::create_dir_all(&secrets)?;
    let token_file = secrets.join("token");
    let token = match std::fs::read_to_string(&token_file) {
        Ok(token) if !token.trim().is_empty() => token.trim().to_owned(),
        _ => {
            let token = format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            );
            let mut making = token_file.as_os_str().to_owned();
            making.push(format!(".{}", std::process::id()));
            let making = PathBuf::from(making);
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            let written = options
                .open(&making)
                .and_then(|mut file| std::io::Write::write_all(&mut file, token.as_bytes()))
                .and_then(|()| std::fs::rename(&making, &token_file));
            if let Err(err) = written {
                let _ = std::fs::remove_file(&making);
                return Err(err.into());
            }
            token
        }
    };

    let port = std::net::TcpListener::bind("127.0.0.1:0")?
        .local_addr()?
        .port();
    let name = format!("aperture-session-{port}");
    let data = match run.session.data.as_deref() {
        Some(data) if data.contains(['/', '\\']) => {
            std::path::absolute(data)?.display().to_string()
        }
        Some(volume) => volume.to_owned(),
        None => format!("aperture-{}", run.session.session_name()),
    };
    let mut command = Command::new(&runtime);
    command.args(["run", "--rm", "--name", &name]);
    // What lets the session's sandbox mount a `/proc` of its own, as docs/install.md says.
    match kind {
        "podman" => {
            command.args(["--security-opt", "unmask=ALL"]);
            #[cfg(target_os = "linux")]
            command.args(["--security-opt", "label=disable"]);
        }
        "docker" => {
            command.args([
                "--security-opt",
                "seccomp=unconfined",
                "--security-opt",
                "apparmor=unconfined",
                "--security-opt",
                "systempaths=unconfined",
            ]);
        }
        _ => {}
    }
    command
        .arg("--volume")
        .arg(format!("{data}:/data"))
        .arg("--volume")
        .arg(format!("{}:/secrets:ro", secrets.display()))
        .args(["--env", "APERTURE_TOKEN_FILE=/secrets/token"])
        .arg("--publish")
        .arg(format!("127.0.0.1:{port}:7900"));
    if !run.session.features.is_empty() {
        command.arg("--env").arg(format!(
            "APERTURE_FEATURES={}",
            run.session.features.join(",")
        ));
    }
    if run.container.shared_proc {
        command.args(["--env", "APERTURE_SHARED_PROC=1"]);
    }
    if run.container.gpu || !run.container.devices.is_empty() {
        if kind == "container" {
            anyhow::bail!("Apple's `container` gives a session no GPU: run it in podman or Docker");
        }
        let devices = match run.container.devices.is_empty() {
            true => vec![default_gpu().to_owned()],
            false => run.container.devices.clone(),
        };
        for device in &devices {
            command.arg("--device").arg(device);
        }
        if !run.container.shared_proc
            && devices.iter().any(|device| !device.starts_with('/'))
            && let Some(spec) = cdi_over_proc()
        {
            anyhow::bail!(
                "{spec} mounts over the container's /proc (its `{CDI_OVER_PROC}` hook), \
                 and the session's sandbox can then mount no /proc of its own. Make the spec \
                 again without that hook:\n\n    \
                 sudo nvidia-ctk cdi generate --disable-hook {CDI_OVER_PROC} --output {spec}\n\n\
                 or run with `--shared-proc`, where the browser shares the container's /proc \
                 and sees its other processes.",
                spec = spec.display(),
            );
        }
        // Rootless, the container's user is in none of the groups the machine's GPU is
        // for, unless it keeps those of whoever runs it.
        if kind == "podman" && devices.iter().any(|device| device.starts_with('/')) {
            command.args(["--group-add", "keep-groups"]);
        }
        info!(?devices, "the session draws on the GPU");
    }
    command.arg(&image);
    if let Some(engine) = run.session.engine {
        command.args(["--engine", engine.name()]);
    }
    let child = command
        .spawn()
        .with_context(|| format!("failed to start {runtime}"))?;
    info!(%image, %runtime, "starting the session in a container");
    Ok(Started {
        child,
        address: format!("127.0.0.1:{port}"),
        token,
        stop: Stop::Container { runtime, name },
    })
}

/// Where podman and Docker read what devices there are beyond those in `/dev` (CDI).
const CDI_DIRS: &[&str] = &["/etc/cdi", "/var/run/cdi"];

/// All NVIDIA's GPUs where a CDI spec tells of them, which `nvidia-ctk cdi generate`
/// writes; the machine's other GPUs otherwise.
fn default_gpu() -> &'static str {
    let nvidia = CDI_DIRS
        .iter()
        .filter_map(|dir| std::fs::read_dir(dir).ok())
        .flatten()
        .filter_map(|entry| std::fs::read_to_string(entry.ok()?.path()).ok())
        .any(|spec| spec.contains("nvidia.com/gpu"));
    match nvidia {
        true => "nvidia.com/gpu=all",
        false => "/dev/dri",
    }
}

/// The hook of NVIDIA's CDI specs that mounts a file of its own over one in the container's
/// `/proc`, after which no other `/proc` can be mounted in it.
const CDI_OVER_PROC: &str = "disable-device-node-modification";

/// The CDI spec on this machine with [`CDI_OVER_PROC`], if any.
fn cdi_over_proc() -> Option<PathBuf> {
    CDI_DIRS
        .iter()
        .filter_map(|dir| std::fs::read_dir(dir).ok())
        .flatten()
        .filter_map(|entry| Some(entry.ok()?.path()))
        .find(|path| std::fs::read_to_string(path).is_ok_and(|spec| spec.contains(CDI_OVER_PROC)))
}

/// Where sessions run here are kept.
fn data_dir() -> anyhow::Result<PathBuf> {
    let dir = dirs::data_dir().context("this system has no data directory")?;
    Ok(dir.join("aperture"))
}

/// Which of the known runtimes `runtime` is, by its name.
fn runtime_kind(runtime: &str) -> &'static str {
    let name = Path::new(runtime)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    RUNTIMES
        .iter()
        .find(|known| name.starts_with(*known))
        .copied()
        .unwrap_or("")
}

async fn found_runtime() -> anyhow::Result<String> {
    for runtime in RUNTIMES {
        let there = Command::new(runtime)
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .await;
        if there.is_ok_and(|status| status.success()) {
            return Ok((*runtime).to_owned());
        }
    }
    anyhow::bail!(
        "no container runtime found: install podman, docker or container, or name one with --runtime"
    )
}

/// Opens `url` in the browser of whoever runs this.
fn open(url: &str) {
    let openers: &[(&str, &[&str])] = if cfg!(target_os = "macos") {
        &[("open", &[])]
    } else if cfg!(windows) {
        &[("rundll32", &["url.dll,FileProtocolHandler"])]
    } else if std::env::var_os("WSL_DISTRO_NAME").is_some()
        || std::env::var_os("WSL_INTEROP").is_some()
    {
        &[
            ("wslview", &[]),
            ("rundll32.exe", &["url.dll,FileProtocolHandler"]),
            ("xdg-open", &[]),
        ]
    } else {
        &[("xdg-open", &[])]
    };
    let mut last = None;
    for (program, args) in openers {
        match std::process::Command::new(program)
            .args(*args)
            .arg(url)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            Ok(_) => return,
            Err(err) => last = Some(err),
        }
    }
    if let Some(err) = last {
        warn!("failed to open a browser: {err}");
    }
}

#[cfg(test)]
mod tests {
    use clap::Parser;

    use super::*;

    #[derive(Parser)]
    struct Cli {
        #[command(flatten)]
        run: Run,
    }

    fn parse(args: &[&str]) -> Result<Run, clap::Error> {
        Cli::try_parse_from(std::iter::once("run").chain(args.iter().copied())).map(|cli| cli.run)
    }

    #[test]
    fn gpu_always_selects_container() {
        let run = parse(&["--gpu"]).expect("parses");
        let placement = Placement::from_run(run, false).expect("valid");
        assert!(matches!(placement, Placement::Container(c) if c.container.gpu));
    }

    #[test]
    fn vm_options_require_vm_flag() {
        for flag in [
            &["--vm-serve"][..],
            &["--vm-files", "/tmp/kit"][..],
            &["--vm-memory", "2048"][..],
            &["--vm-cpus", "4"][..],
        ] {
            assert!(parse(flag).is_err(), "{flag:?} must require --vm");
        }
    }

    #[test]
    fn vm_rejects_incompatible_options() {
        for args in [
            &["--vm", "--gpu"][..],
            &["--vm", "--container"][..],
            &["--vm", "--engine", "firefox"][..],
            &["--vm", "--data", "/tmp/d"][..],
            &["--vm", "--vm-files", "/tmp/k", "--runner-version", "1.0.0"][..],
            &["--vm", "--vm-serve", "--no-open"][..],
        ] {
            let run = parse(args).expect("clap parses");
            assert!(
                Placement::from_run(run, false).is_err(),
                "{args:?} must be rejected"
            );
        }
        let serve = parse(&["--vm", "--vm-serve"]).expect("parses");
        assert!(Placement::from_run(serve, true).is_err());
    }

    #[test]
    fn vm_modes_and_sources() {
        let release = parse(&["--vm", "--runner-version", "1.0.0", "--no-open"]).expect("parses");
        assert!(matches!(
            Placement::from_run(release, false).expect("valid"),
            Placement::Vm(vm::Options {
                source: vm::Source::Release { version: Some(v) },
                mode: vm::Mode::Session {
                    open_browser: false
                },
                ..
            }) if v == "1.0.0"
        ));

        let local_serve = parse(&["--vm", "--vm-files", "/tmp/kit", "--vm-serve"]).expect("parses");
        assert!(matches!(
            Placement::from_run(local_serve, false).expect("valid"),
            Placement::Vm(vm::Options {
                source: vm::Source::Local(p),
                mode: vm::Mode::Serve,
                ..
            }) if p == Path::new("/tmp/kit")
        ));
    }
}
