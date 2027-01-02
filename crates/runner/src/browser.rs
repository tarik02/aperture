//! The session's browser: one engine in a sandbox of its own, from its start to its end.

mod toolbox;
pub use toolbox::Toolbox;

use std::{fs, path::Path, process::Stdio, time::Duration};

use anyhow::Context;
use aperture_runner::{Cdp, DEVTOOLS_AUTHORITY, Engine, Spec, Tcp, Udp};
use futures_util::SinkExt;
use tokio::{
    process::{Child, Command},
    time::{Instant, sleep, timeout},
};
use tokio_tungstenite::tungstenite::Message;
use tracing::warn;

use crate::{cdp, extension};

const READY_WITHIN: Duration = Duration::from_secs(60);
/// A browser asked to close writes its profile out first.
const CLOSE_WITHIN: Duration = Duration::from_secs(15);
const TERMINATE_WITHIN: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(50);
/// How long one question to the endpoint may go unanswered. What takes it into the sandbox
/// accepts a connection before the browser listens, and one made then is never answered.
const ANSWERED_WITHIN: Duration = Duration::from_secs(2);

/// Host trees the browser loads its libraries and fonts from.
const SYSTEM_ROOTS: &[&str] = &[
    "/usr",
    "/lib",
    "/lib64",
    "/bin",
    STORE,
    "/var/cache/fontconfig",
];

/// Where Nix keeps what it builds, a downloaded browser among it.
const STORE: &str = "/nix/store";

/// What the browser is shown of the machine's `/etc`, where the machine has it: how fonts
/// are found, and the certificates the machine trusts, wherever its distribution keeps
/// them. The rest of the browser's `/etc` is the session's own, and of the machine's it
/// sees nothing else.
const MACHINE_ETC: &[&str] = &[
    "fonts",
    "ssl/certs",
    "ssl/cert.pem",
    "ssl/trust-source",
    "pki/tls/certs",
    "pki/tls/cert.pem",
    "pki/ca-trust",
    "ca-certificates",
];

/// What a browser that draws on a GPU is shown of the machine's `/etc` as well: which
/// drivers there are, and how they are set.
const GPU_ETC: &[&str] = &["glvnd", "drirc"];

/// Where NixOS keeps what its `/etc` is links to. What the browser is shown of `/etc` has
/// links through it.
const ETC_STATIC: &str = "/etc/static";

/// The machine's time zone, which the browser takes for its own.
const LOCALTIME: &str = "/etc/localtime";

/// Where a browser looks under `/etc` for what its machine's owner has settled for it:
/// Chromium, and Chrome.
const POLICY_DIRS: &[&str] = &["chromium/policies/managed", "opt/chrome/policies/managed"];

/// Who the browser is in its sandbox, which is not the machine's to tell.
const USER: &str = "browser";

/// What the browser is not to ask whoever uses a session, as none of it is theirs to keep
/// there: the browser keeps no passwords, addresses or cards and so does not offer to, it
/// translates nothing, signs in to nothing and tells of nothing of its own.
fn policy() -> serde_json::Value {
    serde_json::json!({
        "PasswordManagerEnabled": false,
        "PasswordLeakDetectionEnabled": false,
        "AutofillAddressEnabled": false,
        "AutofillCreditCardEnabled": false,
        "TranslateEnabled": false,
        "BrowserSignin": 0,
        "SyncDisabled": true,
        "DefaultBrowserSettingEnabled": false,
        "PromotionalTabsEnabled": false,
        "PrivacySandboxPromptEnabled": false,
        "MetricsReportingEnabled": false,
    })
}

/// Where a GPU's drivers are and what describes the device to them, for a browser that
/// draws on one.
const GPU_ROOTS: &[&str] = &["/run/opengl-driver", "/sys/dev/char", "/sys/devices"];

/// Where the machine has told its GPU's drivers' loaders to look, which the browser's are
/// told as well.
const GPU_VARIABLES: &[&str] = &[
    "GBM_BACKENDS_PATH",
    "__EGL_VENDOR_LIBRARY_DIRS",
    "__EGL_VENDOR_LIBRARY_FILENAMES",
    "LIBVA_DRIVERS_PATH",
    "LIBVA_DRIVER_NAME",
    "VIRGL_DEBUG",
];

/// Where the libraries are that a GPU's drivers load by their names alone, for the
/// browser: in the container image, those a container runtime adds for NVIDIA's GPUs. Not
/// `LD_LIBRARY_PATH`, which names the runner's own.
const GPU_LIBRARY_PATH: &str = "APERTURE_GPU_LIBRARY_PATH";

/// Set where no `/proc` of the sandbox's own can be mounted, as in a container whose `/proc`
/// has something mounted over it: the browser then shares the `/proc` it is started with,
/// and the processes it shows.
const SHARED_PROC: &str = "APERTURE_SHARED_PROC";

/// Ports on the loopback of the browser's sandbox, which is its own: the browser's proxy,
/// and where it serves DevTools.
const PROXY_PORT: u16 = 1080;
const DEVTOOLS_PORT: u16 = 9222;

/// Where a browser with a network of its own asks for names: its own loopback, where the
/// shim takes its questions to the session.
const NAMESERVER: &str = "127.0.0.1";

/// The profile, as the browser sees it.
const PROFILE: &str = "/profile";
const FILES: &str = "/files";

/// What is outside the sandbox that the browser is given in it.
pub struct Given<'a> {
    pub toolbox: Option<&'a Toolbox>,
    /// The compositor's socket. Its directory is the browser's runtime directory.
    pub display: &'a Path,
    /// Where the extension's host reports.
    pub extension_socket: &'a Path,
    /// The unpacked extension.
    pub extension: &'a Path,
    /// The browser's one way out.
    pub egress_socket: &'a Path,
    /// Where the session answers the names a browser with a network of its own asks for.
    pub names_socket: &'a Path,
    pub root: &'a str,
    pub certificate_key: &'a str,
    /// What the sandbox shares with the outside to put its own sockets in.
    pub shared: &'a Path,
    /// The GPU the compositor draws on, for a browser that draws on it too.
    pub render_node: Option<&'a Path>,
}

impl Given<'_> {
    /// Where the browser's DevTools endpoint is reached from outside.
    pub fn devtools_socket(&self) -> std::path::PathBuf {
        self.shared.join("devtools.sock")
    }
}

/// The directories of the session's files that are written from outside the sandbox: what
/// is recorded and what is shot. The browser reads them and writes neither, so nothing in
/// its sandbox puts a link where a recording or a picture is about to be written, which
/// would be written wherever the link points, with the reach of whoever runs the session.
const KEPT_FROM_OUTSIDE: [&str; 2] = ["recordings", "screenshots"];

/// Starts the browser in its sandbox. The browser runs with `--no-sandbox`, so this one is
/// what stands between a compromised renderer and the other sessions: it sees its own
/// profile, cache and files, the sockets of the display, of the extension's host and of its
/// egress, and the host's system trees read only. Of `/run` it gets no more than those
/// sockets. Only its own loopback carries traffic: what it sends goes to the egress
/// socket, and its DevTools endpoint is reached through a socket in `shared` (see the
/// browser shim).
pub fn start(spec: &Spec, given: &Given) -> anyhow::Result<Child> {
    let profile = &spec.profile;
    // What a browser that did not end well left, and takes for another one running.
    for name in spec.engine.process_files() {
        let left = profile.upper.join(name);
        match fs::remove_file(&left) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(err).with_context(|| format!("failed to remove {}", left.display()));
            }
        }
    }
    let home = spec.cache_dir.join("home");
    for dir in [home.join(".cache"), home.join(".config")] {
        fs::create_dir_all(dir)?;
    }

    // Chromium looks for native messaging hosts in its profile, and starts the host inside
    // the sandbox.
    if spec.engine == Engine::Chromium {
        let hosts = profile.upper.join("NativeMessagingHosts");
        fs::create_dir_all(&hosts)?;
        fs::write(
            hosts.join(format!("{}.json", extension::NATIVE_HOST)),
            serde_json::to_vec_pretty(&extension::native_host_manifest(&spec.tools.native_host))?,
        )?;
    }
    let program = spec
        .tools
        .browser(spec.engine)
        .with_context(|| format!("{} is not installed", spec.engine.name()))?;
    let mut command = network(spec)?;
    sandbox(&mut command, spec, given, &home)?;
    command
        .arg("--")
        .arg(&spec.tools.browser_shim)
        .arg(PROXY_PORT.to_string())
        .arg(given.egress_socket)
        .arg(given.devtools_socket())
        .arg(DEVTOOLS_PORT.to_string())
        .args(spec.network.reaches_out().then_some(given.names_socket))
        .arg("--")
        .arg(program);
    match spec.engine {
        Engine::Chromium => {
            command.args(arguments(spec, given));
        }
        Engine::Firefox => {
            command.args([
                "--kiosk",
                "--no-remote",
                "--remote-debugging-port",
                "9222",
                "--marionette",
                "--profile",
                PROFILE,
            ]);
            command.args(&spec.browser_args);
        }
        Engine::Webkit => {
            command
                .arg(given.shared)
                .arg(serde_json::to_string(&spec.browser)?)
                .arg(serde_json::to_string(&spec.features)?);
        }
    }
    command.env_clear().stdin(Stdio::null());
    own(&mut command, libc::SIGKILL);
    command
        .spawn()
        .with_context(|| format!("failed to start {:?}", command.as_std().get_program()))
}

/// What runs bwrap: bwrap itself, for a browser with no network but its proxy, which
/// bwrap leaves it without; or pasta, which gives bwrap and what it runs a network of
/// their own that reaches out, with TCP, UDP or both. That network takes nothing in, and
/// the machine's own loopback is not in it. pasta makes the user namespace then, and the
/// shim may listen where names are asked for.
fn network(spec: &Spec) -> anyhow::Result<Command> {
    let bwrap = &spec.tools.bwrap;
    if !spec.network.reaches_out() {
        let mut command = Command::new(bwrap);
        command.arg("--unshare-net");
        return Ok(command);
    }
    let pasta = spec.tools.pasta.as_ref();
    let mut command = Command::new(pasta.context("a network of its own takes pasta")?);
    command.args(["--quiet", "--config-net"]);
    // The proxy is reached over a socket, so it takes none of this.
    if spec.network.tcp == Tcp::Proxied {
        command.arg("--no-tcp");
    }
    if spec.network.udp == Udp::None {
        command.arg("--no-udp");
    }
    command
        .args(["-t", "none", "-u", "none", "-T", "none", "-U", "none"])
        .args(["--map-host-loopback", "none"])
        .arg("--")
        .arg(bwrap)
        .args(["--cap-add", "CAP_NET_BIND_SERVICE"]);
    Ok(command)
}

/// bwrap's arguments, up to the command it runs in the sandbox.
fn sandbox(command: &mut Command, spec: &Spec, given: &Given, home: &Path) -> anyhow::Result<()> {
    let Given {
        display,
        extension_socket,
        extension,
        egress_socket,
        names_socket,
        shared,
        render_node,
        ..
    } = *given;
    let profile = &spec.profile;
    let sockets = display.parent().context("the display has no directory")?;
    command.args(["--die-with-parent", "--unshare-uts", "--unshare-ipc"]);
    match std::env::var_os(SHARED_PROC).is_some_and(|value| !value.is_empty()) {
        // The processes the browser sees are then all of the container's, and their ids
        // are the ones `/proc` knows them by.
        true => command.args(["--bind", "/proc", "/proc"]),
        false => command.args(["--unshare-pid", "--proc", "/proc"]),
    };
    command.args([
        "--clearenv",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        "--dir",
        "/run",
    ]);
    if !spec.network.reaches_out() {
        match spec.engine {
            Engine::Chromium => {
                command.args(["--setenv", "APERTURE_ONLINE_LINK", "1"]);
            }
            Engine::Webkit => {
                command.args(["--setenv", "GIO_USE_NETWORK_MONITOR", "base"]);
            }
            Engine::Firefox => {}
        }
    }
    for root in SYSTEM_ROOTS {
        let there = Path::new(root).exists();
        if *root == STORE
            && let Some(store) = &spec.tools.browser_store
        {
            if there {
                command.args(["--overlay-src", root]);
                command.arg("--overlay-src").arg(store);
                command.args(["--ro-overlay", root]);
            } else {
                command.arg("--ro-bind").arg(store).arg(root);
            }
        } else if there {
            command.args(["--ro-bind", root, root]);
        }
    }
    etc(command, spec, given, home)?;
    if spec.engine != Engine::Chromium {
        for path in [
            "/sys/block",
            "/sys/bus",
            "/sys/class",
            "/sys/dev",
            "/sys/devices",
        ] {
            command.args(["--dir", path]);
        }
        command.args([
            "--setenv",
            "PATH",
            "/usr/bin:/bin",
            "--setenv",
            "GTK_A11Y",
            "none",
            "--setenv",
            "GDK_BACKEND",
            "wayland",
            "--setenv",
            "GSETTINGS_BACKEND",
            "memory",
        ]);
        if render_node.is_none() {
            command.args(["--setenv", "GSK_RENDERER", "cairo"]);
        }
        let program = spec
            .tools
            .browser(spec.engine)
            .context("no browser executable")?;
        if !SYSTEM_ROOTS.iter().any(|root| program.starts_with(root)) {
            command.arg("--ro-bind").arg(program).arg(program);
        }
        if let Some(toolbox) = given.toolbox {
            toolbox.configure(command)?;
        }
        if spec.engine == Engine::Firefox {
            let certutil = spec
                .tools
                .certutil
                .as_ref()
                .context("Firefox requires certutil")?;
            if !SYSTEM_ROOTS.iter().any(|root| certutil.starts_with(root)) {
                command.arg("--ro-bind").arg(certutil).arg(certutil);
            }
            command
                .args([
                    "--setenv",
                    "MOZ_ENABLE_WAYLAND",
                    "1",
                    "--setenv",
                    "APERTURE_CERTUTIL",
                ])
                .arg(certutil);
        }
    }
    if let Some(node) = render_node {
        // The device, and what tells its driver which GPU it is.
        command.arg("--dev-bind").arg(node).arg(node);
        for described in GPU_ROOTS {
            if Path::new(described).exists() {
                command.args(["--ro-bind", described, described]);
            }
        }
        // NVIDIA's driver talks to its kernel module through devices of its own as well.
        for entry in fs::read_dir("/dev")?.flatten() {
            if entry.file_name().to_string_lossy().starts_with("nvidia") {
                let device = entry.path();
                command.arg("--dev-bind").arg(&device).arg(&device);
            }
        }
        for name in GPU_VARIABLES {
            if let Some(value) = std::env::var_os(name) {
                command.arg("--setenv").arg(name).arg(value);
            }
        }
        if let Some(path) = std::env::var_os(GPU_LIBRARY_PATH) {
            command.arg("--setenv").arg("LD_LIBRARY_PATH").arg(path);
        }
    }
    command.arg("--dir").arg(sockets);
    command.arg("--bind").arg(display).arg(display);
    if spec.engine == Engine::Chromium {
        command
            .arg("--bind")
            .arg(extension_socket)
            .arg(extension_socket)
            .arg("--ro-bind")
            .arg(&spec.tools.native_host)
            .arg(&spec.tools.native_host);
    }
    if spec.engine != Engine::Webkit {
        command.arg("--ro-bind").arg(extension).arg(extension);
    }
    command.arg("--bind").arg(egress_socket).arg(egress_socket);
    if spec.network.reaches_out() {
        command.arg("--bind").arg(names_socket).arg(names_socket);
    }
    command
        .arg("--bind")
        .arg(shared)
        .arg(shared)
        .arg("--ro-bind")
        .arg(&spec.tools.browser_shim)
        .arg(&spec.tools.browser_shim);
    if profile.lowers.is_empty() {
        command.arg("--bind").arg(&profile.upper).arg(PROFILE);
    } else {
        // bwrap stacks them in the order given, the first at the bottom.
        for lower in &profile.lowers {
            command.arg("--overlay-src").arg(lower);
        }
        command
            .arg("--overlay")
            .arg(&profile.upper)
            .arg(&profile.work)
            .arg(PROFILE);
    }
    command
        .arg("--bind")
        .arg(&spec.cache_dir)
        .arg(&spec.cache_dir)
        .arg("--bind")
        .arg(&spec.files_dir)
        .arg(FILES)
        // Also where it is outside: the automation tools, which run there, name the files
        // a page is to upload by their paths.
        .arg("--bind")
        .arg(&spec.files_dir)
        .arg(&spec.files_dir);
    for kept in KEPT_FROM_OUTSIDE {
        let directory = spec.files_dir.join(kept);
        // A directory of this session's own making, whatever an earlier run of its
        // browser left under the name.
        match fs::symlink_metadata(&directory) {
            Ok(there) if there.is_dir() => {}
            Ok(_) => {
                fs::remove_file(&directory)?;
                fs::create_dir(&directory)?;
            }
            Err(_) => fs::create_dir_all(&directory)?,
        }
        for within in [Path::new(FILES), spec.files_dir.as_path()] {
            command
                .arg("--ro-bind")
                .arg(&directory)
                .arg(within.join(kept));
        }
    }
    command
        .args(["--setenv", "TMPDIR", "/tmp"])
        // File names are UTF-8: without a locale that says so the browser crashes on a
        // file it is handed whose name has more than ASCII.
        .args(["--setenv", "LC_ALL", "C.UTF-8"])
        .arg("--setenv")
        .arg("HOME")
        .arg(home)
        .arg("--setenv")
        .arg("XDG_CACHE_HOME")
        .arg(home.join(".cache"))
        .arg("--setenv")
        .arg("XDG_CONFIG_HOME")
        .arg(home.join(".config"))
        .arg("--setenv")
        .arg("XDG_RUNTIME_DIR")
        .arg(sockets)
        .arg("--setenv")
        .arg("WAYLAND_DISPLAY")
        .arg(display)
        .args(["--setenv", "XDG_SESSION_TYPE", "wayland"])
        .arg("--setenv")
        .arg("APERTURE_EXTENSION_SOCKET")
        .arg(extension_socket);
    Ok(())
}

fn identity(command: &mut Command, spec: &Spec) -> (libc::uid_t, libc::gid_t) {
    // Safety: neither call fails or touches memory.
    let (uid, gid) = unsafe { (libc::getuid(), libc::getgid()) };
    if spec.engine == Engine::Webkit && uid == 0 {
        // WebKit's own bwrap assumes root can create namespaces. Container root cannot.
        if spec.network.reaches_out() {
            // The shim needs pasta's namespace until it has bound port 53.
            command.args(["--setenv", "APERTURE_MAP_USER", "1000"]);
        } else {
            command.args(["--unshare-user", "--uid", "1000", "--gid", "1000"]);
        }
        return (1000, 1000);
    }
    if !spec.network.reaches_out() {
        command.arg("--unshare-user-try");
    }
    (uid, gid)
}

/// The browser's `/etc`, which is the session's own and read only: who the browser is, the
/// names it knows and where it asks for others, and its policy, which it reads from there
/// and from nowhere it can be pointed at; and of the machine's, what is listed and its time
/// zone. Nothing is laid over the machine's `/etc`, which a container's runtime mounts
/// files of its own into, and the kernel lays nothing over those.
fn etc(command: &mut Command, spec: &Spec, given: &Given, home: &Path) -> anyhow::Result<()> {
    let own = spec.runtime_dir.join("etc");
    for dir in POLICY_DIRS {
        let dir = own.join(dir);
        fs::create_dir_all(&dir)?;
        fs::write(
            dir.join("aperture.json"),
            serde_json::to_vec_pretty(&policy())?,
        )?;
    }
    let (uid, gid) = identity(command, spec);
    let mut files = vec![
        (
            "passwd",
            format!("{USER}:x:{uid}:{gid}::{}:/sbin/nologin\n", home.display()),
        ),
        ("group", format!("{USER}:x:{gid}:\n")),
        (
            "nsswitch.conf",
            "passwd: files\ngroup: files\nhosts: files dns\n".to_owned(),
        ),
        // The machine's own names are for the session to answer, not for the browser to
        // know.
        ("hosts", "127.0.0.1 localhost\n::1 localhost\n".to_owned()),
    ];
    if spec.engine == Engine::Firefox {
        files.push(("aperture.pem", given.root.to_owned()));
        files.push(("firefox.js", firefox_preferences(spec)));
    } else if spec.engine == Engine::Webkit {
        files.push(("pages.js", crate::pages::SCRIPT.to_owned()));
    }
    if spec.network.reaches_out() {
        // The machine's resolvers are not the session's, and are often on the machine's
        // loopback, which is not the browser's.
        files.push(("resolv.conf", format!("nameserver {NAMESERVER}\n")));
    }
    command.args(["--tmpfs", "/etc"]);
    for (name, said) in files {
        let file = own.join(name);
        fs::write(&file, said)?;
        command
            .arg("--ro-bind")
            .arg(file)
            .arg(Path::new("/etc").join(name));
    }
    for dir in ["chromium", "opt"] {
        command
            .arg("--ro-bind")
            .arg(own.join(dir))
            .arg(Path::new("/etc").join(dir));
    }
    let gpu: &[&str] = match given.render_node {
        Some(_) => GPU_ETC,
        None => &[],
    };
    let mut trust = if spec.engine == Engine::Chromium {
        None
    } else {
        std::env::var_os("SSL_CERT_FILE")
            .into_iter()
            .map(std::path::PathBuf::from)
            .chain(
                [
                    "/etc/ssl/certs/ca-certificates.crt",
                    "/etc/ssl/certs/ca-bundle.crt",
                    "/etc/pki/tls/certs/ca-bundle.crt",
                    "/etc/ssl/ca-bundle.pem",
                    "/etc/ssl/cert.pem",
                ]
                .map(std::path::PathBuf::from),
            )
            .filter_map(|path| path.canonicalize().ok())
            .find(|path| path.is_file())
    };
    if spec.engine == Engine::Webkit {
        let mut roots = trust
            .as_ref()
            .map(fs::read)
            .transpose()?
            .unwrap_or_default();
        roots.push(b'\n');
        roots.extend_from_slice(given.root.as_bytes());
        roots.push(b'\n');
        let bundle = own.join("cert.pem");
        fs::write(&bundle, roots)?;
        trust = Some(bundle);
    }
    if let Some(bundle) = &trust {
        // A symlink in the host's certs directory can point outside the sandbox.
        command
            .arg("--ro-bind")
            .arg(bundle)
            .arg("/etc/ssl/cert.pem");
        command.args([
            "--symlink",
            "/etc/ssl/cert.pem",
            "/etc/ssl/certs/ca-certificates.crt",
            "--symlink",
            "/etc/ssl/cert.pem",
            "/etc/ssl/certs/ca-bundle.crt",
            "--setenv",
            "SSL_CERT_FILE",
            "/etc/ssl/cert.pem",
            "--setenv",
            "NIX_SSL_CERT_FILE",
            "/etc/ssl/cert.pem",
        ]);
    }
    for name in MACHINE_ETC.iter().chain(gpu) {
        if trust.is_some() && matches!(*name, "ssl/certs" | "ssl/cert.pem") {
            continue;
        }
        let shown = Path::new("/etc").join(name);
        // Where it is and not where a link says: the link's own path may not be in the
        // sandbox.
        if let Ok(kept) = fs::canonicalize(&shown) {
            command.arg("--ro-bind").arg(kept).arg(shown);
        }
    }
    for link in [ETC_STATIC, LOCALTIME] {
        let Ok(kept) = fs::canonicalize(link) else {
            continue;
        };
        if SYSTEM_ROOTS.iter().any(|root| kept.starts_with(root)) {
            // As a link, which is what tells the browser the time zone's name.
            command.arg("--symlink").arg(kept).arg(link);
        } else if link == LOCALTIME {
            command.arg("--ro-bind").arg(kept).arg(link);
        }
    }
    command.args(["--remount-ro", "/etc"]);
    Ok(())
}

fn firefox_preferences(spec: &Spec) -> String {
    let mut prefs = serde_json::json!({
        "devtools.policy.disabled": true,
        "network.proxy.type": 1,
        "network.proxy.socks": "127.0.0.1",
        "network.proxy.socks_port": PROXY_PORT,
        "network.proxy.socks_version": 5,
        "network.proxy.socks_remote_dns": true,
        "network.proxy.socks5_remote_dns": true,
        "network.proxy.no_proxies_on": "",
        "network.proxy.allow_hijacking_localhost": true,
        "network.trr.mode": 5,
        "network.captive-portal-service.enabled": false,
        "network.connectivity-service.enabled": false,
        "browser.shell.checkDefaultBrowser": false,
        "browser.startup.homepage_override.mstone": "ignore",
        "browser.aboutwelcome.enabled": false,
        "browser.startup.homepage": "about:blank",
        "browser.startup.page": 3,
        "browser.sessionstore.restore_on_demand": false,
        "browser.sessionstore.resume_from_crash": true,
        "browser.tabs.warnOnClose": false,
        "browser.warnOnQuit": false,
        "browser.link.open_newwindow": 2,
        "browser.link.open_newwindow.restriction": 0,
        "focusmanager.testmode": false,
        "datareporting.policy.dataSubmissionPolicyBypassNotification": true,
        "browser.newtabpage.enabled": false,
        "signon.rememberSignons": false,
        "dom.disable_beforeunload": true,
        "dom.w3c_touch_events.enabled": 1,
        "remote.bidi.dismiss_file_pickers.enabled": true,
        "toolkit.legacyUserProfileCustomizations.stylesheets": true,
        "browser.download.folderList": 2,
        "browser.download.dir": "/files/downloads",
        "browser.download.alwaysOpenPanel": false,
        "browser.download.useDownloadDir": true,
        "marionette.port": 2828
    });
    let options = spec.browser;
    if options.instant_scrolling {
        prefs["general.smoothScroll"] = false.into();
    }
    if options.reduced_motion {
        prefs["ui.prefersReducedMotion"] = 1.into();
    }
    if options.autoplay {
        prefs["media.autoplay.default"] = 0.into();
    }
    if options.overlay_scrollbars {
        prefs["widget.gtk.overlay-scrollbars.enabled"] = true.into();
    }
    prefs
        .as_object()
        .expect("preferences")
        .iter()
        .map(|(key, value)| format!("user_pref(\"{key}\",{value});\n"))
        .collect()
}

/// What Chromium is started with.
fn arguments(spec: &Spec, given: &Given) -> Vec<String> {
    let extension = given.extension.display();
    let cache = spec.cache_dir.display();
    let fixed = [
        "--remote-debugging-address=127.0.0.1",
        "--remote-allow-origins=*",
        // Everything goes to the proxy, also what names the sandbox's own loopback,
        // where the browser's DevTools endpoint is: a page has no business there.
        "--proxy-bypass-list=<-loopback>",
        // Datagrams have no way out.
        "--disable-quic",
        "--ozone-platform=wayland",
        // Fields take text as text, whatever keyboard it takes to write it.
        "--enable-wayland-ime",
        "--wayland-text-input-version=3",
        // Pages are told of the touchscreen fingers come in by, whatever the browser makes
        // of the compositor's.
        "--touch-events=enabled",
        // No browser interface around the page, and none of the hints a fullscreen
        // window shows otherwise.
        "--kiosk",
        // The pages there were when the session last ran, with their histories.
        "--restore-last-session",
        // The browser would quit with its last window, and the extension closes the
        // window a page leaves for one of its own.
        "--keep-alive-for-test",
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        // Nor does it ask which search engine to use, or whether to bring back the pages
        // of a session that did not end well, which it brings back anyway.
        "--disable-search-engine-choice-screen",
        "--hide-crash-restore-bubble",
        "--disable-breakpad",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-domain-reliability",
        "--disable-client-side-phishing-detection",
        "--no-pings",
        "--use-gl=angle",
    ];
    let drawn = match given.render_node {
        // The browser draws on the GPU the compositor draws on, and hands it its pages as
        // buffers there.
        Some(node) => vec![
            "--use-angle=gles-egl".to_owned(),
            format!("--render-node-override={}", node.display()),
            "--ignore-gpu-blocklist".to_owned(),
            "--enable-gpu-rasterization".to_owned(),
            "--enable-zero-copy".to_owned(),
        ],
        None => vec![
            "--use-angle=swiftshader".to_owned(),
            "--enable-unsafe-swiftshader".to_owned(),
        ],
    };
    let own = [
        format!("--user-data-dir={PROFILE}"),
        format!("--disk-cache-dir={cache}"),
        format!("--media-cache-dir={cache}"),
        format!("--disable-extensions-except={extension}"),
        format!("--load-extension={extension}"),
        format!("--remote-debugging-port={DEVTOOLS_PORT}"),
        format!("--proxy-server=socks5://127.0.0.1:{PROXY_PORT}"),
        // An extension may tap a tab only once its user has pointed it at the tab, unless
        // it is named here.
        format!("--allowlisted-extension-id={}", extension::ID),
        // The session's own certificates are good for any name, here and nowhere else.
        format!(
            "--ignore-certificate-errors-spki-list={}",
            given.certificate_key
        ),
    ];
    let browser = spec.browser;
    let chosen = [
        (browser.instant_scrolling, "--disable-smooth-scrolling"),
        (browser.reduced_motion, "--force-prefers-reduced-motion"),
        (
            browser.autoplay,
            "--autoplay-policy=no-user-gesture-required",
        ),
        (browser.no_web_security, "--disable-web-security"),
    ]
    .into_iter()
    .filter(|&(on, _)| on)
    .map(|(_, argument)| argument.to_owned());
    // Chromium takes the last of the features it is told to enable and none before, and so
    // with those to disable: the session's are told together with those the arguments for
    // every browser name.
    let mut enabled: Vec<String> = browser
        .overlay_scrollbars
        .then(|| "OverlayScrollbar".to_owned())
        .into_iter()
        .collect();
    // A finger that rests on a link or a picture opens the page's menu, and does not pick it
    // up to drag: the drag had no menu come, and took the next touch as well.
    let mut disabled = vec!["TouchDragAndDrop".to_owned()];
    let mut given_args = Vec::new();
    for argument in &spec.browser_args {
        if let Some(named) = argument.strip_prefix(ENABLE_FEATURES) {
            enabled.extend(named.split(',').map(str::to_owned));
        } else if let Some(named) = argument.strip_prefix(DISABLE_FEATURES) {
            disabled.extend(named.split(',').map(str::to_owned));
        } else {
            given_args.push(argument.clone());
        }
    }
    let enable = (!enabled.is_empty()).then(|| format!("{ENABLE_FEATURES}{}", enabled.join(",")));
    own.into_iter()
        .chain(fixed.map(str::to_owned))
        .chain(drawn)
        .chain(chosen)
        .chain(enable)
        .chain([format!("{DISABLE_FEATURES}{}", disabled.join(","))])
        .chain(given_args)
        .collect()
}

const ENABLE_FEATURES: &str = "--enable-features=";
const DISABLE_FEATURES: &str = "--disable-features=";

fn endpoint_poll_step(attempt: u32) -> Duration {
    match attempt {
        0..=3 => Duration::from_millis(5),
        4..=7 => Duration::from_millis(10),
        8..=11 => Duration::from_millis(25),
        _ => POLL,
    }
}

/// Waits for the browser to serve DevTools, and asks it for the path of the browser
/// target's WebSocket.
pub async fn endpoint(socket: &Path) -> anyhow::Result<Cdp> {
    let deadline = Instant::now() + READY_WITHIN;
    let mut attempt = 0;
    loop {
        // Refused until the browser listens.
        let said = aperture_gateway::ask_as(socket, DEVTOOLS_AUTHORITY, "/json/version");
        let said = match timeout(ANSWERED_WITHIN, said).await {
            Ok(said) => said,
            Err(_) => Err(anyhow::anyhow!("it did not answer")),
        };
        let refused = match said {
            Ok(version) => {
                let url = version["webSocketDebuggerUrl"].as_str();
                if let Some((url, at)) = url.and_then(|url| Some((url, url.find("/devtools/")?))) {
                    return Ok(Cdp {
                        socket: socket.to_owned(),
                        browser_path: url[at..].to_owned(),
                    });
                }
                anyhow::anyhow!("it names no browser target")
            }
            Err(err) => err,
        };
        if Instant::now() >= deadline {
            return Err(refused.context("the browser did not open its DevTools endpoint in time"));
        }
        sleep(endpoint_poll_step(attempt)).await;
        attempt += 1;
    }
}

/// Asks the browser to close, which lets it write its profile out, and waits for it.
pub async fn close(cdp: &Cdp, browser: &mut Child) {
    let asked = async {
        let mut socket = cdp::open(cdp, &cdp.browser_path).await?;
        socket
            .send(Message::text(r#"{"id":1,"method":"Browser.close"}"#))
            .await?;
        anyhow::Ok(browser.wait().await?)
    };
    match timeout(CLOSE_WITHIN, asked).await {
        Ok(Ok(_)) => {}
        Ok(Err(err)) => warn!("failed to ask the browser to close: {err:#}"),
        Err(_) => warn!("the browser did not close in time"),
    }
}

/// Makes the child die with the runner, however the runner dies.
fn own(command: &mut Command, signal: libc::c_int) {
    // Safety: `prctl` is async-signal-safe, and nothing else runs between fork and exec.
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, signal) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

/// Terminates the browser if it still runs, and kills it when that does not end it.
pub async fn stop(browser: &mut Child) {
    let Some(pid) = browser.id() else {
        return;
    };
    // Safety: the child is not reaped yet, so the pid is still its own.
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
    if timeout(TERMINATE_WITHIN, browser.wait()).await.is_err() {
        warn!("the browser did not stop in time; killing it");
        if let Err(err) = browser.kill().await {
            warn!(%err, "the browser was not killed");
        }
    }
}
