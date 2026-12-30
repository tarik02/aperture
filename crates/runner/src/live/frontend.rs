use std::{io::Read, path::Path, sync::Arc};

use anyhow::Context;
use aperture_runner::Spec;
use axum::{
    Router,
    extract::{Path as RoutePath, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};

use crate::beneath::Beneath;

pub fn firefox(spec: &Spec) -> anyhow::Result<Router> {
    let program = spec.tools.firefox.as_deref().context("missing Firefox")?;
    let program = match &spec.tools.browser_store {
        Some(store) => store.join(program.strip_prefix("/nix/store")?),
        None => program.to_owned(),
    };
    let package = program
        .parent()
        .and_then(Path::parent)
        .context("missing Firefox package")?;
    let assets = Beneath::open(&package.join("share/aperture/firefox-devtools"))
        .context("Firefox DevTools requires the matching frontend beside Firefox")?;
    Ok(Router::new()
        .route("/devtools/frontend/{*path}", get(asset))
        .with_state(Arc::new(assets)))
}

async fn asset(
    State(root): State<Arc<Beneath>>,
    RoutePath(path): RoutePath<String>,
    headers: HeaderMap,
) -> Response {
    if path == "host.js" {
        return (
            [(header::CONTENT_TYPE, "text/javascript")],
            include_str!("../native/firefox/host.js"),
        )
            .into_response();
    }
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let gzip = path.ends_with(".js")
        && headers
            .get(header::ACCEPT_ENCODING)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.split(',').any(|item| item.trim() == "gzip"));
    let read = tokio::task::spawn_blocking(move || {
        let mut bytes = Vec::new();
        let compressed = gzip
            .then(|| root.file(Path::new(&format!("{path}.gz"))).ok())
            .flatten();
        let mut headers = HeaderMap::new();
        if let Some(mut file) = compressed {
            file.read_to_end(&mut bytes)?;
            headers.insert(
                header::CONTENT_ENCODING,
                header::HeaderValue::from_static("gzip"),
            );
        } else {
            root.file(Path::new(&path))?.read_to_end(&mut bytes)?;
        }
        std::io::Result::Ok((headers, bytes))
    });
    match read.await {
        Ok(Ok((headers, bytes))) => {
            (headers, [(header::CONTENT_TYPE, mime.as_ref())], bytes).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
