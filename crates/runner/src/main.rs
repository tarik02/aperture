//! Runs one session: its compositor and, in a sandbox, the browser on it. It serves the
//! session to those who watch it, reports where the session is reached in the status file,
//! and stops the browser on SIGTERM.

mod alone;
mod automation;
mod beneath;
mod browser;
mod cdp;
mod certificates;
mod egress;
mod events;
mod extension;
mod files;
mod idle;
mod live;
mod names;
mod native;
mod pace;
mod pages;
mod presence;
mod restore;
mod targets;

mod proto {
    connectrpc::include_generated!();
}

use std::{
    fs, os::unix::fs::DirBuilderExt, path::Path, process::ExitCode, sync::Arc, time::Duration,
};

use anyhow::{Context, bail};
use aperture_runner::{Engine, Live, Phase, Spec, Status, lock_path, spec_path, write_status};
use clap::Parser;
use tokio::{
    process::Child,
    signal::unix::{Signal, SignalKind, signal},
    task::JoinHandle,
    time::timeout,
};
use tracing::{info, warn};

use crate::{alone::Front, live::record::Recordings, native::Browser};

const TARGET_READY_WITHIN: Duration = Duration::from_secs(30);
/// How long the browser has to bring back a page of the session's last run, or to open one,
/// before the session asks itself whether it has any to bring.
const FIRST_PAGE_WITHIN: Duration = Duration::from_secs(5);
/// How long the last pictures of the session's tabs may take, all of them: stopping does
/// not wait on them for long.
const PREVIEW_WITHIN: Duration = Duration::from_secs(2);

// Children are told to die with the thread that started them (see `own`). `main`'s future
// runs on the main thread, the one that lives as long as the runner, so they are started
// from it and never from a spawned task.
#[tokio::main]
async fn main() -> anyhow::Result<ExitCode> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    // Installed before downloading the browser: runner-launcher.sh sets INT/TERM to SIG_IGN
    // for bwrap, which this process inherits until signal handlers replace it.
    let mut stop = Stop::new()?;

    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let (mut spec, front): (Spec, _) = match &arguments[..] {
        // Its own name is what the first argument stands for here.
        [first, ..] if first == "serve" => {
            let mut serve = alone::Serve::parse_from(&arguments);
            tokio::select! {
                downloaded = serve.download_browser() => downloaded?,
                () = stop.asked() => return Ok(ExitCode::SUCCESS),
            }
            let (spec, front) = serve.session()?;
            front.listen().await?;
            (spec, Some(front))
        }
        [first, second, ..] if first == "browser" && second == "install" => {
            let install = alone::Install::parse_from(&arguments[1..]);
            let dir = tokio::select! {
                installed = aperture_runner::downloaded::install(install.engine, install.release.as_deref()) => installed?,
                () = stop.asked() => return Ok(ExitCode::SUCCESS),
            };
            println!("{}", dir.display());
            return Ok(ExitCode::SUCCESS);
        }
        [flag] if flag == "--version" || flag == "-V" => {
            println!("aperture-runner {}", *aperture_runner::VERSION);
            return Ok(ExitCode::SUCCESS);
        }
        // What the control plane lists of a session's tools is generated from this.
        [command] if command == "tools" => {
            println!("{}", serde_json::to_string_pretty(&automation::specs())?);
            return Ok(ExitCode::SUCCESS);
        }
        [runtime_dir] => {
            let spec =
                fs::read(spec_path(Path::new(runtime_dir))).context("failed to read the spec")?;
            (serde_json::from_slice(&spec).context("invalid spec")?, None)
        }
        _ => {
            eprintln!(
                "usage: aperture-runner RUNTIME_DIR\n       aperture-runner serve --data DIR\n       aperture-runner browser install"
            );
            return Ok(ExitCode::from(2));
        }
    };
    spec.features = spec.features.for_engine(spec.engine);
    let runtime_dir = spec.runtime_dir.clone();

    // Held until the runner exits, see `aperture_runner::is_alive`. Whoever looks holds it
    // for an instant, hence the wait.
    let lock = fs::File::create(lock_path(&runtime_dir)).context("failed to create the lock")?;
    lock.lock()
        .context("failed to lock the runtime directory")?;

    let mut status = Status {
        phase: Phase::Starting,
        pid: std::process::id(),
        cdp: None,
        devtools: None,
        live: None,
        failure: None,
    };
    write_status(&runtime_dir, &status)?;

    let outcome = run(&spec, &mut status, front.as_ref(), &mut stop).await;
    status.cdp = None;
    status.devtools = None;
    status.live = None;
    let code = match outcome {
        Ok(()) => {
            status.phase = Phase::Stopped;
            ExitCode::SUCCESS
        }
        Err(err) => {
            warn!("session failed: {err:#}");
            status.phase = Phase::Failed;
            status.failure = Some(format!("{err:#}"));
            ExitCode::FAILURE
        }
    };
    write_status(&runtime_dir, &status)?;
    Ok(code)
}

/// The runner being told to stop.
struct Stop {
    terminate: Signal,
    interrupt: Signal,
}

impl Stop {
    fn new() -> std::io::Result<Self> {
        Ok(Self {
            terminate: signal(SignalKind::terminate())?,
            interrupt: signal(SignalKind::interrupt())?,
        })
    }

    async fn asked(&mut self) {
        tokio::select! {
            _ = self.terminate.recv() => {}
            _ = self.interrupt.recv() => {}
        }
    }
}

/// A service of the session, which ends with it and not before.
type Service = JoinHandle<std::io::Result<()>>;

/// What a session runs beside its browser, and what ends with it.
struct Session {
    toolbox: Option<Arc<browser::Toolbox>>,
    compositor: aperture_compositor::Handle,
    egress: Arc<egress::Egress>,
    /// The browser's way out, where its names are answered, and the socket tunnels
    /// attach to.
    ways_out: [Service; 3],
    registry: targets::Registry,
    sound: Arc<live::sound::Sound>,
    /// From when the browser serves DevTools.
    live: Option<Service>,
    /// The icons of the tabs' pages, and the pages to ask for them, from then too.
    icons: Option<(Arc<live::icons::Icons>, pages::Pages)>,
    recordings: Option<Recordings>,
    /// The tabs' clocks, from when the browser serves DevTools.
    idle: Option<idle::IdleTabs>,
    /// Of a session that runs on its own.
    served: Option<JoinHandle<()>>,
}

async fn run(
    spec: &Spec,
    status: &mut Status,
    front: Option<&Front>,
    stop: &mut Stop,
) -> anyhow::Result<()> {
    // The browser's runtime directory holds the sockets of the display and of the
    // extension's host and nothing else: it is all of the session's runtime directory that
    // the sandbox gets to see.
    let sockets = spec.runtime_dir.join("browser");
    match fs::remove_dir_all(&sockets) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err).context("failed to clear the browser's runtime directory"),
    }
    fs::DirBuilder::new().mode(0o700).create(&sockets)?;
    let display = sockets.join("wayland-0");
    let compositor = aperture_compositor::start(aperture_compositor::Config {
        socket: display.clone(),
        viewport: aperture_compositor::Viewport {
            width: spec.viewport.width,
            height: spec.viewport.height,
            scale: spec.viewport.scale,
        },
        cursor_theme: spec.cursor_theme.clone(),
        gpu: spec.gpu && std::env::var_os("APERTURE_VM_PIXMAN").is_none(),
        frame_layouts: if spec.gpu {
            live::frame_layouts()
        } else {
            Vec::new()
        },
    })
    .context("failed to start the compositor")?;

    // The browser has no network: this is its one way out.
    let egress_socket = sockets.join("proxy.sock");
    let policy = egress::Policy::new(&spec.egress_allow)?;
    let certificates = certificates::Certificates::new()?;
    let certificate_key = certificates.key_hash();
    let root = certificates.trust()?;
    let egress = egress::Egress::new(policy, &spec.proxy, certificates)?;
    let names_socket = sockets.join("names.sock");
    let resolves_names = spec.network.reaches_out();
    let ways_out = [
        tokio::spawn({
            let (egress, socket) = (egress.clone(), egress_socket.clone());
            async move { egress.serve(&socket).await }
        }),
        tokio::spawn({
            let (egress, socket) = (egress.clone(), names_socket.clone());
            async move {
                if resolves_names {
                    return egress.serve_names(&socket).await;
                }
                match fs::remove_file(&socket) {
                    Ok(()) => {}
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                    Err(err) => return Err(err),
                }
                std::future::pending().await
            }
        }),
        tokio::spawn({
            let (egress, socket) = (egress.clone(), tunnel_socket(spec));
            let tunnels = spec.features.tunnel;
            async move {
                if tunnels {
                    return egress.serve_local(&socket).await;
                }
                // Without the socket nobody attaches a tunnel: not one an earlier run
                // left either.
                match fs::remove_file(&socket) {
                    Ok(()) => {}
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                    Err(err) => return Err(err),
                }
                std::future::pending().await
            }
        }),
    ];
    // The sandbox is given these sockets as it starts: they have to be there by then.
    let awaited: &[&Path] = if resolves_names {
        &[&egress_socket, &names_socket]
    } else {
        &[&egress_socket]
    };
    for socket in awaited {
        let bound = async {
            while !socket.exists() {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(5), bound)
            .await
            .with_context(|| format!("{} was not bound in time", socket.display()))?;
    }
    let shared = sockets.join("shared");
    fs::DirBuilder::new().mode(0o700).create(&shared)?;

    // Before the browser starts: its extension reports as soon as it runs.
    let extension_socket = sockets.join("extension.sock");
    let extension_dir = spec.runtime_dir.join("extension");
    match spec.engine {
        Engine::Chromium => extension::unpack(&extension_dir, spec.features.sound)?,
        Engine::Firefox => native::firefox::unpack(&extension_dir)?,
        Engine::Webkit => {}
    }
    fs::create_dir_all(spec.files_dir.join(files::DOWNLOADS))?;
    let sound = live::sound::Sound::new();
    let registry = targets::Registry::bind(
        &extension_socket,
        compositor.clone(),
        spec.state_dir.join("tabs.json"),
        sound.clone(),
        aperture_compositor::Viewport {
            width: spec.viewport.width,
            height: spec.viewport.height,
            scale: spec.viewport.scale,
        },
    )
    .context("failed to listen for the extension")?;

    let toolbox = (spec.engine == Engine::Firefox && spec.features.devtools)
        .then(|| Arc::new(browser::Toolbox::new(spec)));
    let given = browser::Given {
        toolbox: toolbox.as_deref(),
        display: &display,
        extension_socket: &extension_socket,
        extension: &extension_dir,
        egress_socket: &egress_socket,
        names_socket: &names_socket,
        certificate_key: &certificate_key,
        root: &root,
        shared: &shared,
        render_node: compositor.render_node().or_else(|| {
            (spec.gpu && std::env::var_os("APERTURE_VM_PIXMAN").is_some())
                .then(|| std::path::Path::new("/dev/dri/renderD128"))
        }),
    };
    let mut browser = browser::start(spec, &given)?;
    let devtools_socket = given.devtools_socket();
    let mut session = Session {
        toolbox,
        compositor,
        egress,
        ways_out,
        registry,
        sound,
        live: None,
        icons: None,
        recordings: None,
        idle: None,
        served: None,
    };
    let outcome = session
        .serve(spec, status, front, &devtools_socket, &mut browser, stop)
        .await;

    browser::stop(&mut browser).await;
    session.end().await;
    outcome
}

fn tunnel_socket(spec: &Spec) -> std::path::PathBuf {
    spec.runtime_dir.join("tunnel.sock")
}

impl Session {
    /// Brings the session up once its browser serves DevTools, and keeps it until it is
    /// told to stop, which is how it ends well, or something of it ends by itself.
    async fn serve(
        &mut self,
        spec: &Spec,
        status: &mut Status,
        front: Option<&Front>,
        devtools_socket: &Path,
        browser: &mut Child,
        stop: &mut Stop,
    ) -> anyhow::Result<()> {
        let connect = native::connect(spec, devtools_socket, self.compositor.clone());
        let (driver, cdp) = tokio::select! {
            result = timeout(Duration::from_secs(60), connect) => result.context("browser connection timed out")??,
            exit = browser.wait() => bail!("the browser exited while starting: {}", exit?),
            () = stop.asked() => return Ok(()),
        };
        let live = self.serve_live(spec, driver.clone()).await?;
        status.live = Some(live.clone());

        // A session is running once there is a page to show.
        let mut ready = self.registry.targets();
        let pages = self.icons.as_ref().map(|(_, pages)| pages.clone());
        let first_target = async {
            // A session whose last tab closed comes back with none, and the browser opens
            // none by itself: it is given an empty one, as a person opens.
            let some = timeout(
                FIRST_PAGE_WITHIN,
                ready.wait_for(|targets| !targets.is_empty()),
            );
            if some.await.is_err()
                && let Some(pages) = &pages
                && !pages.any().await.unwrap_or(true)
            {
                info!(session = %spec.session_id, "the browser brought back no page; opening one");
                if let Err(err) = pages.open_tab("", None, None).await {
                    warn!(session = %spec.session_id, "no page was opened: {err:#}");
                }
            }
            ready
                .wait_for(|targets| !targets.is_empty())
                .await
                .map(|_| ())
        };
        tokio::select! {
            shown = timeout(TARGET_READY_WITHIN, first_target) => {
                shown
                    .context("the browser's first page did not get a window of its own")?
                    .context("the browser's targets are no longer followed")?;
            }
            exit = browser.wait() => bail!("the browser exited while starting: {}", exit?),
            () = stop.asked() => return Ok(()),
        }
        info!(session = %spec.session_id, "session running");
        // Whoever reads the status serves the endpoint to those who reach the session.
        status.cdp = cdp.clone().filter(|_| spec.features.cdp);
        if spec.features.devtools {
            use aperture_runner::Devtools;
            status.devtools = match spec.engine {
                Engine::Chromium => cdp.clone().map(Devtools::Chromium),
                Engine::Firefox => Some(Devtools::Firefox {
                    toolbox: live.socket.clone(),
                }),
                Engine::Webkit => Some(Devtools::WebKit {
                    inspector: live.socket.clone(),
                }),
            };
        }
        status.phase = Phase::Running;
        write_status(&spec.runtime_dir, status)?;
        if let Some(front) = front {
            self.served = Some(
                front
                    .serve(live, status.cdp.clone(), status.devtools.clone())
                    .await?,
            );
        }

        let [way_out, names, tunnels] = &mut self.ways_out;
        let services = [
            ("the browser's way out", Some(way_out)),
            ("the browser's names", Some(names)),
            ("the tunnel's socket", Some(tunnels)),
            ("the live endpoints", self.live.as_mut()),
        ];
        let mut windows = self.compositor.windows();
        tokio::select! {
            exit = browser.wait() => bail!("the browser exited: {}", exit?),
            () = driver.disconnected() => bail!("lost the browser control connection"),
            failed = ended(services) => return Err(failed),
            // The channel closes when the compositor's thread ends.
            _ = async { while windows.changed().await.is_ok() {} } => bail!("the compositor stopped"),
            () = stop.asked() => {}
        }
        status.phase = Phase::Stopping;
        write_status(&spec.runtime_dir, status)?;
        // The tabs are kept as they are now, not as the browser takes them down.
        self.registry.freeze();
        if let Some(idle) = &self.idle {
            idle.freeze(&self.registry.open_tabs().borrow());
        }
        self.keep_previews(spec).await;
        // While the browser still shows what they record.
        if let Some(recordings) = &self.recordings {
            recordings.stop_all().await;
        }
        if let Some(cdp) = cdp {
            browser::close(&cdp, browser).await;
        } else if let Browser::Native(native) = driver {
            if let Some(toolbox) = &self.toolbox {
                toolbox.shutdown().await;
            }
            timeout(Duration::from_secs(15), async {
                native.shutdown().await?;
                anyhow::ensure!(
                    browser.wait().await?.success(),
                    "the browser failed to exit cleanly"
                );
                anyhow::Ok(())
            })
            .await
            .context("the browser did not shut down in time")??;
        }
        if let Some(idle) = &self.idle {
            idle.mark();
        }
        Ok(())
    }

    /// Keeps a small picture of each of the session's tabs, with what the runner keeps of
    /// it: a session at rest is known by them, on whichever node it is looked at. The one
    /// of the tab watched last, or of the newest, is the session's own picture.
    async fn keep_previews(&self, spec: &Spec) {
        let targets = self.registry.targets().borrow().clone();
        let watched = self.registry.tabs().watched();
        let Some(shown) = targets
            .iter()
            .find(|target| Some(target.tab) == watched)
            .or_else(|| targets.iter().max_by_key(|target| target.tab))
            .map(|target| target.tab)
        else {
            return;
        };
        let known: Vec<String> = targets.iter().map(|target| target.id.clone()).collect();
        let known = &known;
        // Those that do not come in time are not waited for, nor kept: the picture of a
        // tab, nor its page's icon, which its page is asked for.
        let kept = targets.iter().map(|target| async move {
            let picture = async {
                let frame = self.compositor.screenshot(target.window).await?;
                let picture =
                    tokio::task::spawn_blocking(move || live::shots::preview(&frame)).await??;
                anyhow::Ok(picture)
            };
            let icon = async {
                let (icons, pages) = self.icons.as_ref()?;
                icons.of(pages, target, known).await
            };
            let (picture, icon) = tokio::join!(
                timeout(PREVIEW_WITHIN, picture),
                timeout(PREVIEW_WITHIN, icon)
            );
            let picture = picture.map_err(anyhow::Error::from).and_then(|made| made);
            (target, picture, icon.ok().flatten())
        });
        let made = futures_util::future::join_all(kept).await;
        let written = async {
            let directory = spec.state_dir.join(aperture_runner::PREVIEWS);
            let aside = spec
                .state_dir
                .join(format!("{}.new", aperture_runner::PREVIEWS));
            match tokio::fs::remove_dir_all(&aside).await {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => return Err(err.into()),
            }
            tokio::fs::create_dir_all(&aside).await?;
            let mut told = aperture_runner::KeptTabs {
                watched: Some(shown),
                tabs: Vec::new(),
            };
            for (target, picture, icon) in made {
                let picture = picture
                    .inspect_err(|err| {
                        warn!(session = %spec.session_id, tab = target.tab, "no picture of a tab is kept: {err:#}");
                    })
                    .ok();
                if let Some(picture) = &picture {
                    tokio::fs::write(aside.join(format!("{}.png", target.tab)), picture).await?;
                    if target.tab == shown {
                        tokio::fs::write(spec.state_dir.join(aperture_runner::PREVIEW), picture)
                            .await?;
                    }
                }
                if let Some(icon) = &icon {
                    tokio::fs::write(aside.join(format!("{}.icon", target.tab)), &icon.bytes)
                        .await?;
                }
                told.tabs.push(aperture_runner::KeptTab {
                    tab: target.tab,
                    title: target.title.clone(),
                    url: target.url.clone(),
                    icon: icon.map(|icon| icon.kind.to_owned()),
                    picture: picture.is_some(),
                });
            }
            tokio::fs::write(
                aside.join(aperture_runner::TABS_KEPT),
                serde_json::to_vec(&told)?,
            )
            .await?;
            match tokio::fs::remove_dir_all(&directory).await {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => return Err(err.into()),
            }
            tokio::fs::rename(&aside, &directory).await?;
            anyhow::Ok(())
        };
        if let Err(err) = written.await {
            // The session is suspended all the same.
            warn!(session = %spec.session_id, "no pictures of the session's tabs are kept: {err:#}");
        }
    }

    /// Connects to the browser and serves the session's live endpoints. Gives where they
    /// are reached.
    async fn serve_live(&mut self, spec: &Spec, driver: Browser) -> anyhow::Result<Live> {
        self.registry.attach(&driver);
        let downloads = files::follow_downloads(
            self.registry.tabs().events().clone(),
            driver.clone(),
            &spec.files_dir,
            spec.features.downloads,
        )
        .await
        .context("failed to follow the browser's downloads")?;
        let targets = || self.registry.targets();
        let tabs = self.registry.tabs();
        if spec.features.mcp {
            tokio::spawn(events::keep_head(
                tabs.events().subscribe(),
                spec.runtime_dir.clone(),
            ));
        }
        let pages = pages::Pages::follow(
            driver.clone(),
            tabs.clone(),
            targets(),
            spec.features.uploads,
        );

        let streams = live::stream::Streams::new(self.compositor.clone());
        let recordings = Recordings::new(
            live::record::Sources {
                streams: streams.clone(),
                compositor: self.compositor.clone(),
                browser: driver.cdp().cloned(),
                targets: targets(),
                sound: self.sound.clone(),
            },
            spec.files_dir.clone(),
            live::record::Editor {
                ffmpeg: spec.tools.ffmpeg.clone(),
                cache: spec.cache_dir.join("ffmpeg"),
            },
            spec.features.recordings,
        );
        let presence = presence::Presence::new(self.compositor.clone(), tabs.events().clone());
        let pace = pace::Paced::restore(spec.state_dir.join("pace.json"));
        let idle = idle::IdleTabs::restore(
            &spec.state_dir,
            &spec.profile.upper,
            &spec.profile.lowers,
            spec.tab_close,
        );
        idle.run(self.registry.open_tabs(), presence.present(), pages.clone());
        self.idle = Some(idle.clone());
        let automation = Arc::new(automation::Automation::new(
            driver.clone(),
            targets(),
            tabs.clone(),
            recordings.clone(),
            pace.clone(),
            spec.files_dir.clone(),
            downloads.clone(),
            pages.clone(),
            &presence,
            idle.clone(),
        ));
        let icons = Arc::new(live::icons::Icons::default());
        self.icons = Some((icons.clone(), pages.clone()));
        let inspector = match &driver {
            Browser::Native(native) if spec.features.devtools => native.clone().inspector(spec)?,
            _ => axum::Router::new(),
        };
        let served = live::Live {
            toolbox: self.toolbox.clone(),
            browser: driver.cdp().cloned(),
            compositor: self.compositor.clone(),
            streams,
            targets: targets(),
            tabs,
            previews: Arc::default(),
            icons: icons.clone(),
            recordings: recordings.clone(),
            pace,
            restore: restore::Restoring::new(spec.restoring),
            egress: self.egress.clone(),
            rtc_ports: spec.rtc_ports,
            rtc_advertised_ips: spec.rtc_advertised_ips.clone(),
            downloads,
            pages,
            sound: self.sound.clone(),
            presence,
            files: spec.files_dir.clone(),
            features: spec.features,
            uploads: Arc::new(live::uploads::Uploads::new(spec.upload_most)),
            idle,
        };
        self.recordings = Some(recordings);
        let socket = spec.runtime_dir.join("live.sock");
        self.live = Some(tokio::spawn({
            let socket = socket.clone();
            async move { live::serve(&socket, served, automation, inspector).await }
        }));
        Ok(Live {
            socket,
            tunnel_socket: tunnel_socket(spec),
        })
    }

    async fn end(self) {
        for service in self.ways_out.into_iter().chain(self.live) {
            service.abort();
        }
        if let Some(served) = self.served {
            served.abort();
        }
        let compositor = self.compositor;
        if let Err(err) = tokio::task::spawn_blocking(move || compositor.stop()).await {
            warn!(%err, "the compositor did not stop well");
        }
    }
}

/// Waits for one of the session's own services to end, and tells which and why: none of
/// them ends while the session runs.
async fn ended<const N: usize>(services: [(&str, Option<&mut Service>); N]) -> anyhow::Error {
    let (names, tasks): (Vec<&str>, Vec<_>) = services
        .into_iter()
        .filter_map(|(name, task)| Some((name, task?)))
        .unzip();
    let (outcome, at, _) = futures_util::future::select_all(tasks).await;
    let name = names[at];
    match outcome {
        Ok(Ok(())) => anyhow::anyhow!("{name} stopped"),
        Ok(Err(err)) => anyhow::Error::from(err).context(format!("{name} failed")),
        Err(err) => anyhow::anyhow!("{name} failed: {err}"),
    }
}
