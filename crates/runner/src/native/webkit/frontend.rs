use std::{io::Read, path::Path, sync::Arc};

use anyhow::Context;
use aperture_runner::Spec;
use axum::{
    Router,
    extract::{Path as RoutePath, State, WebSocketUpgrade},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};

use super::WebKit;
use crate::beneath::Beneath;

pub(super) fn routes(browser: Arc<WebKit>, spec: &Spec) -> anyhow::Result<Router> {
    let program = spec
        .tools
        .webkit
        .as_ref()
        .context("missing WebKit launcher")?;
    let program = match &spec.tools.browser_store {
        Some(store) => store.join(program.strip_prefix("/nix/store")?),
        None => program.clone(),
    };
    let root = program
        .parent()
        .and_then(Path::parent)
        .context("missing WebKit package")?;
    let assets = Beneath::open(&root.join("share/aperture/inspector"))
        .context("missing WebInspectorUI beside the WebKit launcher")?;
    Ok(Router::new()
        .route(
            "/devtools/frontend/{*path}",
            get(asset).with_state(Arc::new(assets)),
        )
        .route("/devtools/page/{view}", get(inspect).with_state(browser)))
}

async fn asset(State(root): State<Arc<Beneath>>, RoutePath(path): RoutePath<String>) -> Response {
    let script = |text| ([(header::CONTENT_TYPE, "text/javascript")], text).into_response();
    let path = match path.as_str() {
        "Session.js" => return script(include_str!("session.js")),
        "Start.js" => return script(include_str!("start.js")),
        "devtools_app.html" => "Main.html".to_owned(),
        _ => path,
    };
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let read = tokio::task::spawn_blocking(move || {
        let mut bytes = Vec::new();
        root.file(Path::new(&path))?.read_to_end(&mut bytes)?;
        std::io::Result::Ok(bytes)
    });
    match read.await {
        Ok(Ok(bytes)) => ([(header::CONTENT_TYPE, mime.as_ref())], bytes).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn inspect(
    State(browser): State<Arc<WebKit>>,
    RoutePath(id): RoutePath<String>,
    upgrade: WebSocketUpgrade,
) -> Response {
    upgrade
        .max_message_size(crate::native::webkit::COMMAND_LIMIT)
        .on_upgrade(move |socket| async move {
            if let Ok(inspector) = browser.inspector_for(&id).await {
                inspector.inspect(socket).await;
            }
        })
}
