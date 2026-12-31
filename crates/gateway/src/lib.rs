//! The way into a session from outside: who a request comes from (see [`auth`]), and the
//! routes the session is reached on, which pass what they get on to the session's own
//! sockets. Whoever serves sessions puts this in front of them.
//!
//! The routes say nothing of which session they are of: that is for whoever mounts them.
//! A session that runs on its own has them at the root; an executor has them below
//! `/sessions/{id}` for each of its sessions.
//!
//! A page of another origin reaches none of them from a browser unless its origin is named
//! (see [`Origin`]).
//!
//! - `/` shows the session, unless that is left out;
//! - `/ws` is the session socket;
//! - `/cdp` is its browser's DevTools endpoint;
//! - `/tunnel` is where a client attaches the session's local tunnel;
//! - `/callers/{subject}` is where the operator dismisses whoever came in as that subject;
//! - the rest is the session's own to answer: `/mcp`, its automation, `/targets`,
//!   `/files`, `/uploads`, `/recordings` and so on.

mod access;
pub mod auth;
mod cdp;
mod live;

use std::{fmt, io, net::SocketAddr, path::PathBuf, str::FromStr, sync::Arc};

use axum::{
    Router,
    extract::{FromRequestParts, RawPathParams},
    http::{HeaderName, HeaderValue, StatusCode, header, request::Parts},
    middleware,
    response::{IntoResponse, Response},
};
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use tower_http::cors::{AllowHeaders, AllowMethods, AllowOrigin, CorsLayer};

pub use access::{Access, Area};
pub use live::{ask, ask_as, look, put, viewer};

/// Who a request to a session comes from, as whoever passed it on says: the subject and
/// the name to show, both percent-encoded, and what they may do (see [`Access`]).
pub const SUBJECT_HEADER: &str = "x-aperture-subject";
pub const NAME_HEADER: &str = "x-aperture-name";
pub const ACCESS_HEADER: &str = "x-aperture-access";
/// The one tab a caller is let see, by its number, where they are let see one alone.
pub const TAB_HEADER: &str = "x-aperture-tab";
/// The one upload a caller sends a piece at a time, by its id, where what let them in is
/// for one file of the uploads: they make that upload, and go on with it alone.
pub const UPLOAD_HEADER: &str = "x-aperture-upload";
/// Told with it where the ticket that let them in ran out since: the upload is still
/// theirs while its pieces keep coming.
pub const LAPSED_HEADER: &str = "x-aperture-lapsed";

/// What the browser calls its DevTools endpoint: where it listens inside its sandbox. The
/// URLs it lists name it.
pub const DEVTOOLS_AUTHORITY: &str = "127.0.0.1:9222";

/// The browser's DevTools endpoint: HTTP and WebSockets on a Unix socket, as the browser
/// serves them on a port of its sandbox.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cdp {
    pub socket: PathBuf,
    /// The path of the browser target's WebSocket, `/devtools/browser/<id>`.
    pub browser_path: String,
}

/// Only Chromium also has a browser target and discovery endpoints.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Devtools {
    Chromium(Cdp),
    Firefox { toolbox: PathBuf },
    WebKit { inspector: PathBuf },
}

/// Where the session is watched and controlled: the session socket, screenshots and the
/// rest, as HTTP on a socket. Whoever reaches the socket is trusted.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Live {
    pub socket: PathBuf,
    /// Where a client's local tunnel is attached: a connection to this socket is the
    /// tunnel's bytes.
    pub tunnel_socket: PathBuf,
}

/// Why a session is not reached.
#[derive(Debug)]
pub struct Refused {
    pub status: StatusCode,
    pub reason: String,
}

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        (self.status, self.reason).into_response()
    }
}

/// The sessions behind the gateway.
pub trait Sessions: Send + Sync + 'static {
    /// The live endpoints of the session, for someone who reaches it.
    fn live<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Live, Refused>>;
    /// Observe without waking the session or counting as activity. A standalone runner
    /// is always live; supervisors that track activity must override this.
    fn observe<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Live, Refused>> {
        self.live(id)
    }
    /// Its DevTools endpoint, likewise.
    fn cdp<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Cdp, Refused>>;
    /// The workbench inspector's connection, where the session offers it.
    fn devtools<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Devtools, Refused>>;
    /// A connection to the session that stays open, for as long as what this returns is
    /// kept.
    fn present(&self, id: &str) -> Box<dyn Send>;
}

/// Which session a request is for: the `id` in the path the routes are mounted at, and
/// nothing where they are mounted for one session only.
pub struct Which(pub String);

impl<S: Send + Sync> FromRequestParts<S> for Which {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let parameters = RawPathParams::from_request_parts(parts, state)
            .await
            .map_err(IntoResponse::into_response)?;
        let id = parameters.iter().find(|(name, _)| *name == "id");
        Ok(Self(id.map(|(_, id)| id.to_owned()).unwrap_or_default()))
    }
}

/// The routes one session is reached on, with the page that shows it or without. Mounted
/// below a path with an `id` in it, they are those of the session of that id. They let
/// anyone in: see [`guarded`].
///
/// All but the page that shows the session answer [`inert`]: a route that is added answers
/// so without saying it.
pub fn router(sessions: Arc<dyn Sessions>, viewer: bool) -> Router {
    let routes = cdp::router(sessions.clone())
        .merge(live::router(sessions))
        .layer(axum::Extension(live::Dismissals::new()))
        .layer(middleware::map_response(inert));
    if viewer {
        routes.route("/", axum::routing::get(async || live::viewer()))
    } else {
        routes
    }
}

/// Has an answer run nothing where a browser shows it by itself. What a session answers
/// with is what its pages made of it: files, pictures, names. It is answered from where
/// the page that shows the session is, and whoever is sent to its address is let in by
/// what their browser keeps for that page, so what would run there runs as them.
///
/// The answer is of the kind it says and no other, and as a document it is one that runs
/// no script, loads nothing and is of no origin. A picture or a video shown in a page is
/// held by neither.
pub async fn inert(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    // One that says more of itself, as an icon that is drawn with styles of its own, is
    // left to: the session's runner is as trusted as this is.
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static("sandbox; default-src 'none'"));
    response
}

/// The routes, for those the keys let in. Pages of `origins` may reach them from a
/// browser; a browser refuses those of any other origin.
pub fn guarded(routes: Router, keys: auth::Keys, origins: &[Origin]) -> Router {
    let routes = routes.layer(middleware::from_fn_with_state(Arc::new(keys), auth::check));
    if origins.is_empty() {
        return routes;
    }
    let any = origins.iter().any(|origin| matches!(origin, Origin::Any));
    let named = origins.iter().filter_map(|origin| match origin {
        Origin::Any => None,
        Origin::One(origin) => Some(origin.clone()),
    });
    let allowed = match any {
        true => AllowOrigin::any(),
        false => AllowOrigin::list(named),
    };
    // Around the check of who asks: a browser asks whether it may before it says who for,
    // and nothing here goes by what a browser sends of itself, such as cookies.
    routes.layer(
        CorsLayer::new()
            .allow_origin(allowed)
            .allow_methods(AllowMethods::mirror_request())
            .allow_headers(AllowHeaders::mirror_request())
            // What a page reads of the answers to a resumable upload, besides the few that
            // any page reads.
            .expose_headers([
                header::LOCATION,
                HeaderName::from_static("upload-offset"),
                HeaderName::from_static("upload-length"),
                HeaderName::from_static("tus-resumable"),
                HeaderName::from_static("tus-version"),
                HeaderName::from_static("tus-extension"),
                HeaderName::from_static("tus-max-size"),
            ]),
    )
}

/// An origin whose pages may reach the routes from a browser, such as
/// `https://app.example.com`; `*` is any origin.
#[derive(Debug, Clone)]
pub enum Origin {
    Any,
    One(HeaderValue),
}

impl FromStr for Origin {
    type Err = String;

    fn from_str(given: &str) -> Result<Self, Self::Err> {
        if given == "*" {
            return Ok(Self::Any);
        }
        // As a browser sends it: a scheme and a host, a port where it is not the
        // scheme's own, and nothing after.
        let rest = given
            .strip_prefix("https://")
            .or_else(|| given.strip_prefix("http://"));
        let plain = rest.is_some_and(|rest| !rest.is_empty() && !rest.contains(['/', '?', '#']));
        let origin = HeaderValue::from_str(given).ok().filter(|_| plain);
        origin.map(Self::One).ok_or_else(|| {
            format!("{given:?} is no origin like https://app.example.com, nor `*` for any")
        })
    }
}

/// Where requests come in: an address, or a Unix socket given as `unix:PATH` or as a path
/// with a `/` in it.
#[derive(Debug, Clone)]
pub enum Listen {
    Address(SocketAddr),
    Socket(PathBuf),
}

impl FromStr for Listen {
    type Err = String;

    fn from_str(given: &str) -> Result<Self, Self::Err> {
        if let Some(path) = given.strip_prefix("unix:") {
            return Ok(Self::Socket(PathBuf::from(path)));
        }
        if given.contains('/') {
            return Ok(Self::Socket(PathBuf::from(given)));
        }
        given.parse().map(Self::Address).map_err(|_| {
            format!("{given:?} is neither an address like 127.0.0.1:7900 nor a socket's path")
        })
    }
}

impl fmt::Display for Listen {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Address(address) => write!(formatter, "{address}"),
            Self::Socket(path) => write!(formatter, "unix:{}", path.display()),
        }
    }
}

/// What was bound to listen on.
pub enum Listening {
    Address(tokio::net::TcpListener),
    Socket(tokio::net::UnixListener),
}

impl Listen {
    pub async fn bind(&self) -> io::Result<Listening> {
        match self {
            Self::Address(address) => tokio::net::TcpListener::bind(address)
                .await
                .map(Listening::Address),
            Self::Socket(path) => {
                // Whoever listened there before is gone, or this fails for the address
                // being theirs.
                if tokio::net::UnixStream::connect(path).await.is_err() {
                    let _ = std::fs::remove_file(path);
                }
                tokio::net::UnixListener::bind(path).map(Listening::Socket)
            }
        }
    }
}

impl Listening {
    /// The address it listens at, with the port the system chose where it was asked for
    /// port 0; none for a Unix socket.
    pub fn address(&self) -> Option<SocketAddr> {
        match self {
            Self::Address(listener) => listener.local_addr().ok(),
            Self::Socket(_) => None,
        }
    }

    /// Serves the routes until `stopped` is, giving open streams a brief drain to close.
    pub async fn serve<F>(self, routes: Router, stopped: F) -> io::Result<()>
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let (shutdown, mut drained) = tokio::sync::watch::channel(false);
        let signal = async move {
            stopped.await;
            let _ = shutdown.send(true);
        };
        let serve = async {
            match self {
                Self::Address(listener) => {
                    axum::serve(listener, routes)
                        .with_graceful_shutdown(signal)
                        .await
                }
                Self::Socket(listener) => {
                    axum::serve(listener, routes)
                        .with_graceful_shutdown(signal)
                        .await
                }
            }
        };
        let drain = async {
            let _ = drained.wait_for(|&stopped| stopped).await;
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        };
        tokio::select! {
            served = serve => served,
            () = drain => Ok(()),
        }
    }
}
