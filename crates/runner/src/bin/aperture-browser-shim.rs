//! Runs the browser inside its sandbox, where the loopback is its own, and stands between
//! it and the sockets that lead out:
//!
//! - what the browser sends to its proxy, on a loopback port, goes on to the session's
//!   egress socket, a Unix socket bound into the sandbox;
//! - what comes to the DevTools socket, a Unix socket the shim makes in a directory shared
//!   with the outside, goes on to the browser's DevTools port on that loopback;
//! - the names a browser with a network of its own asks for, on the loopback's DNS port,
//!   go on to the session's socket for them.
//!
//! The browser knows nothing of Unix sockets for any of them; the shim is the adapter.

use hickory_resolver::proto::op::Message;
use std::{
    io,
    net::{TcpListener, UdpSocket},
    os::unix::{net::UnixListener, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, ExitCode},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpStream, UnixStream},
    runtime::Builder,
    time::timeout,
};

const USAGE: &str = "usage: aperture-browser-shim PROXY_PORT EGRESS_SOCKET DEVTOOLS_SOCKET \
                     DEVTOOLS_PORT [NAMES_SOCKET] -- BROWSER [ARGUMENT...]";

const DNS_PORT: u16 = 53;
/// What a DNS message over UDP may be long when whoever asks says nothing of it.
const DATAGRAM: usize = 512;
const DNS_TIMEOUT: Duration = Duration::from_secs(5);
const ACCEPT_BACKOFF: Duration = Duration::from_millis(100);

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let mut halves = arguments.splitn(2, |argument| argument == "--");
    let (own, browser) = (halves.next().unwrap_or_default(), halves.next());
    let (
        [proxy_port, egress, devtools, devtools_port, names @ ..],
        Some([program, browser_arguments @ ..]),
    ) = (own, browser)
    else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    let (Ok(proxy_port), Ok(devtools_port), [] | [_]) = (
        proxy_port.parse::<u16>(),
        devtools_port.parse::<u16>(),
        names,
    ) else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };

    if std::env::var_os("APERTURE_ONLINE_LINK").is_some()
        && let Err(err) = online_link()
    {
        eprintln!("failed to prepare Chromium's network namespace: {err}");
        return ExitCode::FAILURE;
    }
    if let Some(certutil) = std::env::var_os("APERTURE_CERTUTIL")
        && let Err(err) = firefox(certutil.as_ref())
    {
        eprintln!("failed to prepare Firefox: {err}");
        return ExitCode::FAILURE;
    }
    if let Err(err) = start_relays(
        proxy_port,
        egress.into(),
        devtools.into(),
        devtools_port,
        names.first().map(PathBuf::from),
    ) {
        eprintln!("failed to open the browser's ways out: {err}");
        return ExitCode::FAILURE;
    }

    let mut command = Command::new(program);
    command.args(browser_arguments);
    // Safety: `prctl` is async-signal-safe, and nothing else runs between fork and exec.
    unsafe {
        command.pre_exec(|| {
            // The browser is nothing without its shim.
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
            Ok(())
        });
    }
    match command.status() {
        Ok(status) => ExitCode::from(status.code().unwrap_or(1) as u8),
        Err(err) => {
            eprintln!("failed to start the browser: {err}");
            ExitCode::FAILURE
        }
    }
}

/// Chromium looks for an addressed link other than loopback. Missing kernel support
/// can cost us that signal, but failure to give up the setup privileges must stop us.
fn online_link() -> anyhow::Result<()> {
    use rustix::thread::{
        CapabilitySet, CapabilitySets, capabilities, remove_capability_from_bounding_set,
        set_capabilities,
    };

    // With --dev, bwrap's final user namespace need not own its network namespace.
    let identity = match unshare_user(libc::CLONE_NEWNET) {
        Ok(identity) => identity,
        Err(err) => {
            eprintln!("keeping bwrap's loopback only; Chromium may report offline: {err}");
            return Ok(());
        }
    };
    map_user(identity, identity)?;
    Builder::new_current_thread()
        .enable_io()
        .build()?
        .block_on(setup_links())?;
    for capability in capabilities(None)?.effective {
        remove_capability_from_bounding_set(capability)?;
    }
    set_capabilities(
        None,
        CapabilitySets {
            effective: CapabilitySet::empty(),
            permitted: CapabilitySet::empty(),
            inheritable: CapabilitySet::empty(),
        },
    )?;
    Ok(())
}

async fn setup_links() -> anyhow::Result<()> {
    use rtnetlink::LinkUnspec;

    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let loopback = LinkUnspec::new_with_index(1).up().build();
    handle.link().set(loopback).execute().await?;
    if let Err(err) = dummy_link(&handle).await {
        eprintln!("Chromium may report offline: {err}");
    }
    Ok(())
}

async fn dummy_link(handle: &rtnetlink::Handle) -> anyhow::Result<()> {
    use futures_util::TryStreamExt;
    use rtnetlink::LinkDummy;

    const NAME: &str = "aperture0";
    // Below IPv6's minimum MTU: no automatic link-local address or routes.
    let link = LinkDummy::new(NAME).mtu(1200).up().build();
    handle.link().add(link).execute().await?;
    let link = handle
        .link()
        .get()
        .match_name(NAME)
        .execute()
        .try_next()
        .await?
        .ok_or_else(|| io::Error::other("missing dummy link"))?;
    handle
        .address()
        .add(link.header.index, [192, 0, 2, 1].into(), 32)
        .execute()
        .await?;
    Ok(())
}

// Do profile writes only after entering the browser sandbox, on the mounted overlay.
fn firefox(certutil: &Path) -> io::Result<()> {
    let mut prefs = std::fs::read_to_string("/etc/firefox.js")?;
    if Path::new("/profile/sessionstore.jsonlz4").is_file() {
        prefs.push_str("user_pref(\"browser.sessionstore.resume_session_once\", true);\n");
    }
    std::fs::write("/profile/user.js", prefs)?;
    std::fs::create_dir_all("/profile/chrome")?;
    std::fs::write(
        "/profile/chrome/userChrome.css",
        ":root { --window-min-width: 1px !important; } #navigator-toolbox, #fullscr-toggler {display:none!important}",
    )?;
    let run = |args: &[&str]| -> io::Result<()> {
        let status = Command::new(certutil)
            .args(["-d", "sql:/profile"])
            .args(args)
            .status()?;
        if !status.success() {
            return Err(io::Error::other(format!("certutil {}: {status}", args[0])));
        }
        Ok(())
    };
    if !Path::new("/profile/cert9.db").exists() {
        run(&["-N", "--empty-password"])?;
    } else if Command::new(certutil)
        .args(["-d", "sql:/profile", "-L", "-n", "Aperture session"])
        .output()?
        .status
        .success()
    {
        run(&["-D", "-n", "Aperture session"])?;
    }
    run(&[
        "-A",
        "-n",
        "Aperture session",
        "-t",
        "C,,",
        "-i",
        "/etc/aperture.pem",
    ])
}

struct Listeners {
    outbound: TcpListener,
    inbound: Vec<(UnixListener, u16)>,
    dns: Option<(TcpListener, UdpSocket, PathBuf)>,
    egress: PathBuf,
}

/// Binds all relay listeners before the browser starts, then drives them on a single
/// current-thread runtime thread for as long as the shim runs.
fn start_relays(
    proxy_port: u16,
    egress: PathBuf,
    devtools: PathBuf,
    devtools_port: u16,
    names: Option<PathBuf>,
) -> io::Result<()> {
    let outbound = TcpListener::bind(("127.0.0.1", proxy_port))?;
    outbound.set_nonblocking(true)?;

    // The socket an earlier run left; binding says what else is in the way.
    let _ = std::fs::remove_file(&devtools);
    let mut inbound = vec![(UnixListener::bind(&devtools)?, devtools_port)];
    if std::env::var_os("APERTURE_CERTUTIL").is_some() {
        inbound.push((
            UnixListener::bind(devtools.with_file_name("marionette.sock"))?,
            2828,
        ));
    }
    for (listener, _) in &inbound {
        listener.set_nonblocking(true)?;
    }

    let dns = match names {
        Some(names) => {
            let streams = TcpListener::bind(("127.0.0.1", DNS_PORT))?;
            streams.set_nonblocking(true)?;
            let datagrams = UdpSocket::bind(("127.0.0.1", DNS_PORT))?;
            datagrams.set_nonblocking(true)?;
            Some((streams, datagrams, names))
        }
        None => None,
    };

    if let Ok(user) = std::env::var("APERTURE_MAP_USER") {
        let user = user.parse().map_err(io::Error::other)?;
        map_user(unshare_user(0)?, (user, user))?;
    }
    let runtime = Builder::new_current_thread().enable_all().build()?;
    let listeners = Listeners {
        outbound,
        inbound,
        dns,
        egress,
    };
    std::thread::spawn(move || {
        runtime.block_on(serve(listeners));
    });
    Ok(())
}

type Identity = (libc::uid_t, libc::gid_t);

fn unshare_user(flags: libc::c_int) -> io::Result<Identity> {
    // Safety: the shim is still single-threaded. Only user and network namespaces change.
    let identity = unsafe { (libc::getuid(), libc::getgid()) };
    if unsafe { libc::unshare(libc::CLONE_NEWUSER | flags) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(identity)
}

fn map_user((uid, gid): Identity, (user, group): Identity) -> io::Result<()> {
    std::fs::write("/proc/self/setgroups", "deny")?;
    std::fs::write("/proc/self/uid_map", format!("{user} {uid} 1"))?;
    std::fs::write("/proc/self/gid_map", format!("{group} {gid} 1"))
}

async fn serve(listeners: Listeners) {
    let Listeners {
        outbound,
        inbound,
        dns,
        egress,
    } = listeners;
    let Ok(outbound) = tokio::net::TcpListener::from_std(outbound) else {
        return;
    };
    tokio::spawn(async move {
        loop {
            let Some((mut connection, _)) = accepted(outbound.accept().await).await else {
                continue;
            };
            let egress = egress.clone();
            tokio::spawn(async move {
                match UnixStream::connect(egress).await {
                    Ok(mut out) => {
                        // Without it the connection is only slower.
                        let _ = connection.set_nodelay(true);
                        let _ = copy_both(&mut connection, &mut out).await;
                    }
                    Err(err) => eprintln!("the browser has no way out: {err}"),
                }
            });
        }
    });
    for (listener, port) in inbound {
        let Ok(inbound) = tokio::net::UnixListener::from_std(listener) else {
            return;
        };
        tokio::spawn(async move {
            loop {
                let Some((mut connection, _)) = accepted(inbound.accept().await).await else {
                    continue;
                };
                tokio::spawn(async move {
                    // Refused until the browser listens; whoever connects tries again.
                    if let Ok(mut browser) = TcpStream::connect(("127.0.0.1", port)).await {
                        let _ = browser.set_nodelay(true);
                        let _ = copy_both(&mut browser, &mut connection).await;
                    }
                });
            }
        });
    }
    if let Some((streams, datagrams, names)) = dns {
        if let Ok(streams) = tokio::net::TcpListener::from_std(streams) {
            let asked_of = names.clone();
            tokio::spawn(async move {
                loop {
                    let Some((mut connection, _)) = accepted(streams.accept().await).await else {
                        continue;
                    };
                    let names = asked_of.clone();
                    tokio::spawn(async move {
                        match UnixStream::connect(names).await {
                            Ok(mut session) => {
                                let _ = copy_both(&mut connection, &mut session).await;
                            }
                            Err(err) => {
                                eprintln!("the browser's names have nowhere to go: {err}");
                            }
                        }
                    });
                }
            });
        }
        if let Ok(datagrams) = tokio::net::UdpSocket::from_std(datagrams) {
            let datagrams = Arc::new(datagrams);
            tokio::spawn(async move {
                // As long as a DNS message gets.
                let mut question = vec![0; u16::MAX as usize];
                loop {
                    let Some((length, asker)) =
                        accepted(datagrams.recv_from(&mut question).await).await
                    else {
                        continue;
                    };
                    let asked = question[..length].to_vec();
                    let (names, datagrams) = (names.clone(), datagrams.clone());
                    tokio::spawn(async move {
                        match timeout(DNS_TIMEOUT, answer(&names, &asked)).await {
                            // Whoever asked may be gone by now, and asks again when not.
                            Ok(Ok(reply)) => drop(datagrams.send_to(&reply, asker).await),
                            Ok(Err(err)) => eprintln!("a name was not asked for: {err}"),
                            Err(_) => eprintln!("a name timed out"),
                        }
                    });
                }
            });
        }
    }
    std::future::pending::<()>().await;
}

/// The session's answer to one question, as fits a datagram: one that does not is cut
/// down to its question and says so, and whoever asked asks again over a stream.
async fn answer(names: &Path, question: &[u8]) -> io::Result<Vec<u8>> {
    let mut session = UnixStream::connect(names).await?;
    let length = u16::try_from(question.len()).map_err(io::Error::other)?;
    session.write_all(&length.to_be_bytes()).await?;
    session.write_all(question).await?;
    let mut length = [0; 2];
    session.read_exact(&mut length).await?;
    let mut answer = vec![0; u16::from_be_bytes(length).into()];
    session.read_exact(&mut answer).await?;
    if answer.len() > DATAGRAM {
        let whole = Message::from_vec(&answer).map_err(io::Error::other)?;
        answer = whole.truncate().to_vec().map_err(io::Error::other)?;
    }
    Ok(answer)
}

async fn accepted<T>(connection: io::Result<T>) -> Option<T> {
    match connection {
        Ok(connection) => Some(connection),
        Err(err) => {
            eprintln!("a connection was not taken: {err}");
            tokio::time::sleep(ACCEPT_BACKOFF).await;
            None
        }
    }
}

async fn copy_both<A, B>(a: &mut A, b: &mut B) -> io::Result<()>
where
    A: AsyncRead + AsyncWrite + Unpin + ?Sized,
    B: AsyncRead + AsyncWrite + Unpin + ?Sized,
{
    tokio::io::copy_bidirectional(a, b).await.map(|_| ())
}
