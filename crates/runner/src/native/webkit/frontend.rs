use std::sync::Arc;

use anyhow::Context;
use aperture_runner::Spec;
use axum::{
    Router,
    extract::{Path as RoutePath, State, WebSocketUpgrade},
    response::Response,
    routing::get,
};

use super::WebKit;
use crate::live::frontend;

pub(super) fn routes(browser: Arc<WebKit>, spec: &Spec) -> anyhow::Result<Router> {
    let program = spec
        .tools
        .webkit
        .as_ref()
        .context("missing WebKit launcher")?;
    Ok(
        frontend::routes(spec, program, "inspector", "Main.html", script)?
            .route("/devtools/page/{view}", get(inspect).with_state(browser)),
    )
}

fn script(path: &str) -> Option<&'static str> {
    match path {
        "Session.js" => Some(include_str!("session.js")),
        "Start.js" => Some(include_str!("start.js")),
        _ => None,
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
