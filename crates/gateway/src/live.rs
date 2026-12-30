//! A running session's own endpoints: requests go on to the session, which serves them on
//! a socket of its own. The session's root answers with a page that shows it.

use std::{
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

use axum::{
    Extension, Router,
    body::{Body, Bytes},
    extract::{RawPathParams, Request, State, WebSocketUpgrade, ws::Message},
    http::{Method, StatusCode, Uri, header},
    response::{Html, IntoResponse, Response},
    routing::{delete, get},
};
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use hyper_util::rt::TokioIo;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    sync::broadcast,
};
use tracing::debug;

use crate::{
    ACCESS_HEADER, LAPSED_HEADER, NAME_HEADER, SUBJECT_HEADER, Sessions, TAB_HEADER, UPLOAD_HEADER,
    Which, auth::Caller,
};

/// A caller the operator dismissed from a session: the session's id, and the subject.
type Dismissed = (String, String);

/// Tells the sockets that are open into sessions which callers are dismissed.
#[derive(Clone)]
pub(crate) struct Dismissals(broadcast::Sender<Dismissed>);

impl Dismissals {
    pub(crate) fn new() -> Self {
        Self(broadcast::channel(DISMISSALS).0)
    }

    /// Ends when a caller's socket into a session is to be closed whatever it does, and
    /// says why: what let them in has run out, or was taken back. Dismissals are heard
    /// from when this is asked for, which is before the client is answered: one dismissed
    /// while it comes in is dismissed. Whoever nobody vouched for is not put out.
    pub(crate) fn out(
        &self,
        id: String,
        caller: Option<Caller>,
    ) -> impl Future<Output = &'static str> + Send + 'static {
        let mut dismissed = self.0.subscribe();
        async move {
            let Some(caller) = caller else {
                return std::future::pending().await;
            };
            let lapsed = async {
                match caller.until {
                    Some(until) => {
                        if let Ok(left) = until.duration_since(SystemTime::now()) {
                            tokio::time::sleep(left).await;
                        }
                    }
                    None => std::future::pending().await,
                }
            };
            let dismissed = async {
                loop {
                    match dismissed.recv().await {
                        Ok((session, subject)) if session == id && subject == caller.subject => {
                            break;
                        }
                        Ok(_) => {}
                        Err(broadcast::error::RecvError::Lagged(_)) => break,
                        Err(broadcast::error::RecvError::Closed) => std::future::pending().await,
                    }
                }
            };
            tokio::select! {
                () = lapsed => "what let you in has run out",
                () = dismissed => "what let you in was taken back",
            }
        }
    }
}

/// Dismissals waiting for a socket that is slow to hear of them. One that falls further
/// behind ends, as if it were dismissed: it cannot tell that it was not.
const DISMISSALS: usize = 64;

/// What a client is told its socket was closed for: nothing of the protocol is wrong.
pub(crate) const CLOSED_BY_POLICY: u16 = 1008;

/// How often a client's session socket is pinged, and how long one that says nothing is
/// kept. The runner pings its own end, which the gateway's WebSocket client answers on the
/// local socket: without this, a client that drops without closing stays in the session.
const PINGED_EVERY: Duration = Duration::from_secs(15);
const SILENT_FOR: Duration = Duration::from_secs(50);

pub fn router(sessions: Arc<dyn Sessions>) -> Router {
    Router::new()
        .route("/ws", get(session_socket))
        .route("/devtools/firefox", get(session_socket))
        .route("/tunnel", get(tunnel))
        .route("/callers/{subject}", delete(dismiss))
        .fallback(forward)
        .with_state(sessions)
}

/// Closes the session sockets of everyone who came into the session as `subject`: for
/// whoever signs tickets, when what it gave them for is taken back. It is the operator's
/// to ask, and a ticket that is still good lets its holder in again.
async fn dismiss(
    Which(id): Which,
    Extension(dismissals): Extension<Dismissals>,
    parameters: RawPathParams,
) -> StatusCode {
    let subject = parameters.iter().find(|(name, _)| *name == "subject");
    let Some((_, subject)) = subject else {
        return StatusCode::NOT_FOUND;
    };
    // Nobody listening is nobody to dismiss.
    let _ = dismissals.0.send((id, subject.to_owned()));
    StatusCode::NO_CONTENT
}

/// The workbench: the page that shows a session, which finds the session where the page
/// itself is. It tells nobody where it came from: its address may carry what let its
/// holder in.
pub fn viewer() -> Response {
    let told = [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
    ];
    let page = Html(include_str!(concat!(env!("OUT_DIR"), "/workbench.html")));
    (told, page).into_response()
}

/// Whatever else is asked of a session is the session's own to answer.
async fn forward(
    State(sessions): State<Arc<dyn Sessions>>,
    Which(id): Which,
    Extension(dismissals): Extension<Dismissals>,
    request: Request,
) -> Response {
    // As the client wrote it: a path taken apart and put together again is another one
    // where it has escapes. What the client asks with goes on too, but for what let it in
    // here, which is nothing of the session's.
    let asked = request.uri().query().unwrap_or_default().split('&');
    let asked: Vec<&str> = asked
        .filter(|pair| {
            let name = pair.split_once('=').map_or(*pair, |(name, _)| name);
            !pair.is_empty() && name != "token" && name != "name"
        })
        .collect();
    let mut rest = request.uri().path().to_owned();
    if !asked.is_empty() {
        rest = format!("{rest}?{}", asked.join("&"));
    }
    forward_to(&*sessions, &dismissals, &id, &rest, request).await
}

fn strip_caller_headers(headers: &mut axum::http::HeaderMap) {
    for name in [
        SUBJECT_HEADER,
        NAME_HEADER,
        ACCESS_HEADER,
        TAB_HEADER,
        UPLOAD_HEADER,
        LAPSED_HEADER,
    ] {
        headers.remove(name);
    }
}

/// Sends the request to the session's runner, which serves HTTP on `socket`.
async fn send(
    socket: &std::path::Path,
    request: Request,
) -> anyhow::Result<hyper::Response<hyper::body::Incoming>> {
    let stream = UnixStream::connect(socket).await?;
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(async move {
        if let Err(err) = connection.await {
            debug!(%err, "the connection to a runner failed");
        }
    });
    Ok(sender.send_request(request).await?)
}

/// Asks the session's runner for what it shows at `path`, for whoever only looks at it:
/// as nobody, and telling it of the request no more than which picture the asker has.
/// Unlike what is passed on to the session, this is no use of it.
pub async fn look(
    socket: &std::path::Path,
    path: &str,
    asked: &axum::http::HeaderMap,
) -> anyhow::Result<Response> {
    let mut request = axum::http::Request::builder()
        .uri(path)
        .header(header::HOST, "runner");
    if let Some(has) = asked.get(header::IF_NONE_MATCH) {
        request = request.header(header::IF_NONE_MATCH, has);
    }
    let answer = send(socket, request.body(Body::empty())?).await?;
    Ok(answer.map(Body::new))
}

/// Only the MCP event dispatcher may receive a passive request. It consumes these
/// POSTs before tool dispatch and rejects a body whose method differs from the header.
/// In particular, the header on any other endpoint cannot opt it out of activity.
fn observes_events(request: &Request) -> bool {
    let path = request.uri().path();
    request.method() == Method::POST
        && (path == "/mcp" || path.starts_with("/mcp/"))
        && request.headers().get_all("mcp-method").iter().any(|value| {
            matches!(
                value.as_bytes(),
                b"events/list" | b"events/poll" | b"events/stream"
            )
        })
}

/// Passes the request on to the session's runner, as a request for `path` there.
async fn forward_to(
    sessions: &dyn Sessions,
    dismissals: &Dismissals,
    id: &str,
    path: &str,
    mut request: Request,
) -> Response {
    // Subscribe before any await: dismissal while the runner prepares its answer
    // must also end a stream, even before its first chunk.
    let caller = request.extensions().get::<Caller>().cloned();
    let out = dismissals.out(id.to_owned(), caller.clone());
    let observing = observes_events(&request);
    let endpoint = if observing {
        sessions.observe(id)
    } else {
        sessions.live(id)
    };
    let live = match endpoint.await {
        Ok(live) => live,
        Err(refused) => return refused.into_response(),
    };
    let here = (!observing).then(|| sessions.present(id));
    // The session knows nothing of these paths or of tokens.
    *request.uri_mut() = match path.parse::<Uri>() {
        Ok(uri) => uri,
        Err(err) => return (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
    };
    request.headers_mut().remove(header::AUTHORIZATION);
    match caller {
        Some(caller) => {
            if let Err(err) = caller.name_in(request.headers_mut()) {
                return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response();
            }
        }
        // Whoever mounted the routes lets anyone in: nobody is vouched for, whatever the
        // request says of itself.
        None => strip_caller_headers(request.headers_mut()),
    }

    match send(&live.socket, request).await {
        Ok(response) => {
            let events = response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(';').next())
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("text/event-stream"));
            response.map(|incoming| {
                let stream = futures_util::stream::unfold(
                    (incoming.into_data_stream(), here),
                    |(mut data, here)| async move {
                        data.next().await.map(|chunk| (chunk, (data, here)))
                    },
                );
                if events {
                    Body::from_stream(stream.take_until(out))
                } else {
                    Body::from_stream(stream)
                }
            })
        }
        Err(err) => (StatusCode::BAD_GATEWAY, format!("{err:#}")).into_response(),
    }
}

/// A client's session socket: its messages go to the session's runner and back as they are.
async fn session_socket(
    uri: Uri,
    State(sessions): State<Arc<dyn Sessions>>,
    Which(id): Which,
    caller: Option<Extension<Caller>>,
    Extension(dismissals): Extension<Dismissals>,
    upgrade: WebSocketUpgrade,
) -> Response {
    use tokio_tungstenite::tungstenite::{Message as RunnerMessage, client::IntoClientRequest};

    let caller = caller.map(|Extension(caller)| caller);
    let out = dismissals.out(id.clone(), caller.clone());
    let live = match sessions.live(&id).await {
        Ok(live) => live,
        Err(refused) => return refused.into_response(),
    };
    let runner = async {
        let stream = UnixStream::connect(&live.socket).await?;
        let endpoint = match uri.path() {
            "/devtools/firefox" => "ws://runner/devtools/firefox",
            _ => "ws://runner/ws",
        };
        let mut request = endpoint.into_client_request()?;
        match &caller {
            Some(caller) => caller.name_in(request.headers_mut())?,
            None => strip_caller_headers(request.headers_mut()),
        }
        anyhow::Ok(tokio_tungstenite::client_async(request, stream).await)
    };
    let runner = match runner.await {
        Ok(Ok((runner, _))) => runner,
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response))) => {
            return response.status().into_response();
        }
        Ok(Err(err)) => return (StatusCode::BAD_GATEWAY, err.to_string()).into_response(),
        Err(err) => return (StatusCode::BAD_GATEWAY, format!("{err:#}")).into_response(),
    };
    let here = sessions.present(&id);
    upgrade.on_upgrade(move |client| async move {
        let _here = here;
        // A side that fails is done, as one that closes is.
        let (mut to_runner, mut from_runner) = runner.split();
        let (to_client, mut from_client) = client.split();
        // Two tell the client things: what the runner says, and why it is put out.
        let to_client = tokio::sync::Mutex::new(to_client);
        let up = async {
            let mut ping = tokio::time::interval(PINGED_EVERY);
            ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ping.tick().await;
            let mut said = Instant::now();
            loop {
                tokio::select! {
                    frame = from_client.next() => match frame {
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                        Some(Ok(message)) => {
                            said = Instant::now();
                            let message = match message {
                                Message::Binary(data) => RunnerMessage::Binary(data),
                                Message::Text(text) => RunnerMessage::Text(text.as_str().into()),
                                Message::Ping(_) | Message::Pong(_) | Message::Close(_) => continue,
                            };
                            if to_runner.send(message).await.is_err() {
                                break;
                            }
                        }
                    },
                    _ = ping.tick() => {
                        if said.elapsed() > SILENT_FOR {
                            debug!("a client that says nothing is gone");
                            break;
                        }
                        // A stalled write on the client socket must not hold back the silence check.
                        let left = SILENT_FOR.saturating_sub(said.elapsed());
                        let sent = tokio::time::timeout(left, async {
                            to_client
                                .lock()
                                .await
                                .send(Message::Ping(Default::default()))
                                .await
                        })
                        .await;
                        if !matches!(sent, Ok(Ok(()))) {
                            debug!("a client that takes no ping is gone");
                            break;
                        }
                    }
                }
            }
        };
        let down = async {
            while let Some(Ok(message)) = from_runner.next().await {
                let message = match message {
                    RunnerMessage::Binary(data) => Message::Binary(data),
                    RunnerMessage::Text(text) => Message::Text(text.as_str().into()),
                    // The runner's reason for closing is the client's to read.
                    RunnerMessage::Close(Some(frame)) => {
                        let frame = axum::extract::ws::CloseFrame {
                            code: frame.code.into(),
                            reason: frame.reason.as_str().into(),
                        };
                        // A client that is gone already reads no reason.
                        let _ = to_client
                            .lock()
                            .await
                            .send(Message::Close(Some(frame)))
                            .await;
                        break;
                    }
                    RunnerMessage::Close(None) => break,
                    _ => continue,
                };
                if to_client.lock().await.send(message).await.is_err() {
                    break;
                }
            }
        };
        // Either side ending ends the socket, and so does its caller being put out.
        let reason = tokio::select! {
            biased;
            reason = out => reason,
            () = up => return,
            () = down => return,
        };
        // Revoke the runner connection even when the caller stopped reading.
        drop((to_runner, from_runner));
        let frame = axum::extract::ws::CloseFrame {
            code: CLOSED_BY_POLICY,
            reason: reason.into(),
        };
        let _ = to_client
            .into_inner()
            .send(Message::Close(Some(frame)))
            .await;
    })
}

/// A client attaches the session's local tunnel: the WebSocket's binary messages are the
/// tunnel's bytes, passed to the runner and back as they are.
async fn tunnel(
    State(sessions): State<Arc<dyn Sessions>>,
    Which(id): Which,
    caller: Option<Extension<Caller>>,
    Extension(dismissals): Extension<Dismissals>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let live = match sessions.live(&id).await {
        Ok(live) => live,
        Err(refused) => return refused.into_response(),
    };
    // Before the client is answered: a session that takes no tunnels has no socket for them.
    let runner = match UnixStream::connect(&live.tunnel_socket).await {
        Ok(runner) => runner,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return (StatusCode::NOT_FOUND, "the session takes no tunnels").into_response();
        }
        Err(err) => {
            let reason = format!("failed to reach the session's tunnel: {err}");
            return (StatusCode::BAD_GATEWAY, reason).into_response();
        }
    };
    let here = sessions.present(&id);
    let out = dismissals.out(id, caller.map(|Extension(caller)| caller));
    upgrade
        .protocols([aperture_tunnel::SUBPROTOCOL])
        .on_upgrade(move |client| async move {
            let _here = here;
            // A side that fails is done, as one that closes is.
            let (mut from_runner, mut to_runner) = runner.into_split();
            let (mut to_client, mut from_client) = client.split();
            let up = async {
                while let Some(Ok(message)) = from_client.next().await {
                    let sent = match message {
                        Message::Binary(data) => to_runner.write_all(&data).await,
                        Message::Close(_) => break,
                        _ => Ok(()),
                    };
                    if sent.is_err() {
                        break;
                    }
                }
            };
            let down = async {
                let mut chunk = vec![0; 16 * 1024];
                while let Ok(read) = from_runner.read(&mut chunk).await {
                    let data = Bytes::copy_from_slice(&chunk[..read]);
                    if read == 0 || to_client.send(Message::Binary(data)).await.is_err() {
                        break;
                    }
                }
            };
            // Either side ending ends the tunnel, and so does its caller being put out.
            tokio::select! {
                () = up => {}
                () = down => {}
                _ = out => {}
            }
        })
}

/// Asks the session's runner for something it says as JSON.
pub async fn ask(socket: &std::path::Path, path: &str) -> anyhow::Result<serde_json::Value> {
    ask_as(socket, "runner", path).await
}

/// Asks whoever serves HTTP on `socket` for something it says as JSON, as the host it
/// takes requests for.
pub async fn ask_as(
    socket: &std::path::Path,
    host: &str,
    path: &str,
) -> anyhow::Result<serde_json::Value> {
    let stream = UnixStream::connect(socket).await?;
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(connection);
    let request = axum::http::Request::builder()
        .uri(path)
        .header(header::HOST, host)
        .body(Body::empty())?;
    let response = sender.send_request(request).await?;
    let status = response.status();
    let said = response.into_body().collect().await?.to_bytes();
    anyhow::ensure!(status.is_success(), "{}", String::from_utf8_lossy(&said));
    Ok(serde_json::from_slice(&said)?)
}

/// Sends the session's runner a request with a JSON body, and fails unless it took it.
pub async fn put(socket: &std::path::Path, path: &str, body: Vec<u8>) -> anyhow::Result<()> {
    let stream = UnixStream::connect(socket).await?;
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(connection);
    let request = axum::http::Request::builder()
        .method(axum::http::Method::PUT)
        .uri(path)
        .header(header::HOST, "runner")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))?;
    let response = sender.send_request(request).await?;
    let status = response.status();
    let said = response.into_body().collect().await?.to_bytes();
    anyhow::ensure!(status.is_success(), "{}", String::from_utf8_lossy(&said));
    Ok(())
}
