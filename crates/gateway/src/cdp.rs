//! A running session's DevTools endpoint: the browser's WebSocket
//! at `/sessions/{id}/cdp`, and below it the browser's own discovery routes (`json/version`,
//! `json/list`, ...) and target WebSockets (`devtools/page/<id>`), so that a client given
//! the one URL finds the rest as it would on the browser's port.

use std::{path::PathBuf, sync::Arc};

use axum::{
    Extension, Router,
    body::{Body, Bytes},
    extract::{
        OriginalUri, State, WebSocketUpgrade,
        ws::{Message as ClientMessage, WebSocket},
    },
    http::{HeaderMap, Method, Request, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::{any, get},
};
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use hyper_util::rt::TokioIo;
use tokio::net::UnixStream;
use tokio_tungstenite::tungstenite::{Message as BrowserMessage, protocol::WebSocketConfig};

use crate::{
    DEVTOOLS_AUTHORITY, Devtools, Sessions, Which,
    auth::Caller,
    live::{CLOSED_BY_POLICY, Dismissals},
};

pub fn router(sessions: Arc<dyn Sessions>) -> Router {
    Router::new()
        .route("/cdp", get(browser))
        .route("/cdp/devtools/{*target}", get(target))
        .route("/devtools/frontend/{*asset}", get(frontend))
        .route("/devtools/page/{target}", get(target))
        .route("/cdp/json", any(discovery))
        .route("/cdp/json/{*rest}", any(discovery))
        .with_state(sessions)
}

pub(crate) const FRONTEND_COOKIE: &str = "aperture_devtools";

/// A cookie here loads only the frontend's static assets; it never opens a CDP socket.
pub(crate) fn frontend_cookie(request: &Request<Body>) -> Option<&str> {
    let path = request.uri().path();
    let rest = match path.strip_prefix("/sessions/") {
        Some(session) => session.split_once('/')?.1,
        None => path.trim_start_matches('/'),
    };
    if request.method() != Method::GET || !rest.starts_with("devtools/frontend/") {
        return None;
    }
    request
        .headers()
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|pair| {
            let (name, value) = pair.trim().split_once('=')?;
            (name == FRONTEND_COOKIE).then_some(value)
        })
}

/// Serves the engine's own frontend, so it always matches the browser's protocol version.
async fn frontend(
    State(sessions): State<Arc<dyn Sessions>>,
    Which(id): Which,
    OriginalUri(original): OriginalUri,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    let (socket, prefix, policy) = match sessions.devtools(&id).await {
        Ok(Devtools::Chromium(cdp)) => (
            cdp.socket,
            "/devtools/",
            "sandbox allow-scripts allow-same-origin allow-downloads",
        ),
        Ok(Devtools::Firefox { toolbox }) => (
            toolbox,
            "/devtools/frontend/",
            concat!(
                "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'self'; ",
                "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; ",
                "connect-src 'self'; worker-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'"
            ),
        ),
        Ok(Devtools::WebKit { inspector }) => (
            inspector,
            "/devtools/frontend/",
            concat!(
                "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'self'; ",
                "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' blob:; ",
                "connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'"
            ),
        ),
        Err(refused) => return refused.into_response(),
    };
    let asset = uri
        .path()
        .strip_prefix("/devtools/frontend/")
        .unwrap_or_default();
    let decoded = percent_encoding::percent_decode_str(asset).decode_utf8_lossy();
    if decoded
        .split(['/', '\\'])
        .any(|part| part == "." || part == "..")
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let asked = async {
        let stream = UnixStream::connect(&socket).await?;
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
        tokio::spawn(connection);
        let mut request = Request::builder()
            .uri(format!("{prefix}{asset}"))
            .header(header::HOST, DEVTOOLS_AUTHORITY);
        if prefix == "/devtools/frontend/"
            && let Some(encodings) = headers.get(header::ACCEPT_ENCODING)
        {
            request = request.header(header::ACCEPT_ENCODING, encodings);
        }
        let request = request.body(Body::empty())?;
        let response = sender.send_request(request).await?;
        let (parts, body) = response.into_parts();
        anyhow::Ok((parts, body.collect().await?.to_bytes()))
    };
    let (parts, body) = match asked.await {
        Ok(answered) => answered,
        Err(err) => return (StatusCode::BAD_GATEWAY, format!("{err:#}")).into_response(),
    };
    let mut response = (parts.status, body).into_response();
    for name in [header::CONTENT_TYPE, header::CONTENT_ENCODING] {
        if let Some(value) = parts.headers.get(&name) {
            response.headers_mut().insert(name, value.clone());
        }
    }
    // This is the browser's bundled application, rather than a document from a page.
    response.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        axum::http::HeaderValue::from_static(policy),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        axum::http::HeaderValue::from_static("no-referrer"),
    );
    // Relative module and stylesheet requests cannot carry the initial query's token.
    // Keep it for this frontend alone, leaving CDP itself on explicit credentials.
    if let Some(token) = original.query().and_then(|query| {
        query
            .split('&')
            .find_map(|pair| pair.strip_prefix("token="))
    }) {
        // The default path is the public document's directory, including any prefix
        // stripped by a reverse proxy before this request reached the gateway.
        let cookie = format!("{FRONTEND_COOKIE}={token}; HttpOnly; SameSite=Strict");
        if let Ok(cookie) = cookie.parse() {
            response.headers_mut().insert(header::SET_COOKIE, cookie);
        }
    }
    response
}

async fn browser(
    State(sessions): State<Arc<dyn Sessions>>,
    Which(id): Which,
    caller: Option<Extension<Caller>>,
    Extension(dismissals): Extension<Dismissals>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let out = dismissals.out(id.clone(), caller.map(|Extension(caller)| caller));
    match sessions.cdp(&id).await {
        Ok(cdp) => {
            let here = sessions.present(&id);
            connect(upgrade, cdp.socket, cdp.browser_path, usize::MAX, here, out).await
        }
        Err(refused) => refused.into_response(),
    }
}

async fn target(
    State(sessions): State<Arc<dyn Sessions>>,
    Which(id): Which,
    caller: Option<Extension<Caller>>,
    Extension(dismissals): Extension<Dismissals>,
    uri: Uri,
    upgrade: WebSocketUpgrade,
) -> Response {
    // `/cdp/devtools/...`, which is `/devtools/...` to the browser.
    let path = uri.path().strip_prefix("/cdp").unwrap_or(uri.path());
    let out = dismissals.out(id.clone(), caller.map(|Extension(caller)| caller));
    let endpoint = if uri.path().starts_with("/cdp/") {
        sessions.cdp(&id).await.map(Devtools::Chromium)
    } else {
        sessions.devtools(&id).await
    };
    match endpoint {
        Ok(endpoint) => {
            let here = sessions.present(&id);
            let (socket, limit) = match endpoint {
                Devtools::Chromium(cdp) => (cdp.socket, usize::MAX),
                Devtools::Firefox { toolbox } => (toolbox, 1024 * 1024),
                Devtools::WebKit { inspector } => (inspector, 128 * 1024),
            };
            connect(upgrade, socket, path.to_owned(), limit, here, out).await
        }
        Err(refused) => refused.into_response(),
    }
}

/// Passes a client's WebSocket on to one of the browser's, which is reached before the
/// client is answered: a browser that does not answer is told as such.
///
/// CDP messages carry screenshots and whole documents, so neither side limits their size.
async fn connect(
    upgrade: WebSocketUpgrade,
    socket: PathBuf,
    path: String,
    limit: usize,
    here: Box<dyn Send>,
    out: impl Future<Output = &'static str> + Send + 'static,
) -> Response {
    let config = WebSocketConfig::default()
        .max_message_size(None)
        .max_frame_size(None);
    let url = format!("ws://{DEVTOOLS_AUTHORITY}{path}");
    let connected = async {
        let stream = UnixStream::connect(&socket).await?;
        let connected =
            tokio_tungstenite::client_async_with_config(url, stream, Some(config)).await?;
        anyhow::Ok(connected.0)
    };
    let browser = match connected.await {
        Ok(browser) => browser,
        Err(err) => {
            let reason = format!("failed to reach the browser: {err:#}");
            return (StatusCode::BAD_GATEWAY, reason).into_response();
        }
    };
    upgrade
        .max_message_size(limit)
        .max_frame_size(limit)
        .on_upgrade(move |client| async move {
            let _here = here;
            relay(client, browser, out).await;
        })
}

/// Passes messages both ways until either side closes or fails, which ends both, or until
/// the client is put out: DevTools reads all the browser has, and is not left to whoever
/// was let in once.
async fn relay<S>(
    client: WebSocket,
    browser: tokio_tungstenite::WebSocketStream<S>,
    out: impl Future<Output = &'static str>,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (to_client, mut from_client) = client.split();
    let (to_browser, mut from_browser) = browser.split();
    // Two tell each side things: what the other says, and that it is over.
    let to_client = tokio::sync::Mutex::new(to_client);
    let to_browser = tokio::sync::Mutex::new(to_browser);
    let up = async {
        while let Some(Ok(message)) = from_client.next().await {
            let message = match message {
                ClientMessage::Text(text) => BrowserMessage::text(text.as_str()),
                ClientMessage::Binary(bytes) => BrowserMessage::binary(bytes),
                ClientMessage::Ping(bytes) => BrowserMessage::Ping(bytes),
                ClientMessage::Pong(bytes) => BrowserMessage::Pong(bytes),
                ClientMessage::Close(_) => break,
            };
            if to_browser.lock().await.send(message).await.is_err() {
                break;
            }
        }
        let _ = to_browser.lock().await.close().await;
    };
    let down = async {
        while let Some(Ok(message)) = from_browser.next().await {
            let message = match message {
                BrowserMessage::Text(text) => ClientMessage::text(text.as_str()),
                BrowserMessage::Binary(bytes) => ClientMessage::binary(bytes),
                BrowserMessage::Ping(bytes) => ClientMessage::Ping(bytes),
                BrowserMessage::Pong(bytes) => ClientMessage::Pong(bytes),
                BrowserMessage::Close(Some(frame)) => {
                    let frame = axum::extract::ws::CloseFrame {
                        code: frame.code.into(),
                        reason: frame.reason.as_str().into(),
                    };
                    let _ = to_client
                        .lock()
                        .await
                        .send(ClientMessage::Close(Some(frame)))
                        .await;
                    return;
                }
                BrowserMessage::Close(None) | BrowserMessage::Frame(_) => break,
            };
            if to_client.lock().await.send(message).await.is_err() {
                break;
            }
        }
        let _ = to_client.lock().await.close().await;
    };
    let reason = tokio::select! {
        biased;
        reason = out => reason,
        () = up => return,
        () = down => return,
    };
    // Revoke the connection even if the client stopped reading.
    drop((to_browser, from_browser));
    let frame = axum::extract::ws::CloseFrame {
        code: CLOSED_BY_POLICY,
        reason: reason.into(),
    };
    let _ = to_client
        .into_inner()
        .send(ClientMessage::Close(Some(frame)))
        .await;
}

/// Names this route in place of the browser's own address in what the browser listed, as
/// whoever asked reaches it. A proxy before the gateway says in `X-Forwarded-Prefix` what it
/// stripped of the path, such as a node's `/n/<id>`, and in `X-Forwarded-Proto` whether it
/// was reached over TLS. They are taken as they come: they only change what is told back to
/// the one who sent them.
fn rewrite(text: &str, headers: &HeaderMap, prefix: &str) -> String {
    let said = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(',').next())
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    let host = said(header::HOST.as_str()).unwrap_or("localhost");
    let stripped = said("x-forwarded-prefix")
        .unwrap_or_default()
        .trim_end_matches('/');
    let scheme = match said("x-forwarded-proto") {
        Some(proto) if proto.eq_ignore_ascii_case("https") => "wss",
        _ => "ws",
    };
    let here = format!("{host}{stripped}{prefix}");
    // `webSocketDebuggerUrl` carries a scheme, `devtoolsFrontendUrl` names it as its
    // parameter (`ws=` or `wss=`), and anything else is the bare address. One pass, so an
    // address put in, which may itself be the browser's own, is not rewritten again.
    let mut rewritten = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(DEVTOOLS_AUTHORITY) {
        let before = &rest[..at];
        if let Some(head) = before.strip_suffix("ws://") {
            rewritten.push_str(head);
            rewritten.push_str(scheme);
            rewritten.push_str("://");
        } else if let Some(head) = before.strip_suffix("ws=") {
            rewritten.push_str(head);
            rewritten.push_str(scheme);
            rewritten.push('=');
        } else {
            rewritten.push_str(before);
        }
        rewritten.push_str(&here);
        rest = &rest[at + DEVTOOLS_AUTHORITY.len()..];
    }
    rewritten.push_str(rest);
    rewritten
}

/// The browser's HTTP discovery routes. The browser names its own address in the WebSocket
/// URLs it lists, which a client could not reach, or not with the gateway's say; they are
/// rewritten to this route.
async fn discovery(
    State(sessions): State<Arc<dyn Sessions>>,
    Which(id): Which,
    OriginalUri(original): OriginalUri,
    uri: Uri,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let cdp = match sessions.cdp(&id).await {
        Ok(cdp) => cdp,
        Err(refused) => return refused.into_response(),
    };
    // Where the session is to whoever asks, which the paths here do not say.
    let prefix = original
        .path()
        .strip_suffix(uri.path())
        .unwrap_or_default()
        .to_owned()
        + "/cdp";
    let rest = uri
        .path_and_query()
        .map_or("", |rest| rest.as_str())
        .strip_prefix("/cdp")
        .unwrap_or("/json");
    let asked = async {
        let stream = UnixStream::connect(&cdp.socket).await?;
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
        tokio::spawn(connection);
        // The browser answers only those who call it by its own address.
        let request = Request::builder()
            .method(method)
            .uri(rest)
            .header(header::HOST, DEVTOOLS_AUTHORITY)
            .body(Body::empty())?;
        let response = sender.send_request(request).await?;
        let status = response.status();
        anyhow::Ok((status, response.into_body().collect().await?.to_bytes()))
    };
    let (status, body) = match asked.await {
        Ok(answered) => answered,
        Err(err) => return (StatusCode::BAD_GATEWAY, format!("{err:#}")).into_response(),
    };
    let body = match std::str::from_utf8(&body) {
        Ok(text) => Bytes::from(rewrite(text, &headers, &prefix)),
        Err(_) => body,
    };
    (
        status,
        [(header::CONTENT_TYPE, "application/json; charset=UTF-8")],
        body,
    )
        .into_response()
}
