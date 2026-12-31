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
    routes(
        spec,
        program,
        "firefox-devtools",
        "devtools_app.html",
        firefox_script,
    )
}

type Script = fn(&str) -> Option<&'static str>;

fn firefox_script(path: &str) -> Option<&'static str> {
    (path == "host.js").then_some(include_str!("../native/firefox/host.js"))
}

pub fn routes(
    spec: &Spec,
    program: &Path,
    directory: &str,
    entry: &'static str,
    script: Script,
) -> anyhow::Result<Router> {
    let program = match &spec.tools.browser_store {
        Some(store) => store.join(program.strip_prefix("/nix/store")?),
        None => program.to_owned(),
    };
    let package = program
        .parent()
        .and_then(Path::parent)
        .context("missing browser package")?;
    let assets = Beneath::open(&package.join("share/aperture").join(directory))
        .with_context(|| format!("missing {directory} frontend beside the browser"))?;
    Ok(Router::new()
        .route("/devtools/frontend/{*path}", get(asset))
        .with_state(Frontend {
            root: Arc::new(assets),
            entry,
            script,
        }))
}

#[derive(Clone)]
struct Frontend {
    root: Arc<Beneath>,
    entry: &'static str,
    script: Script,
}

async fn asset(
    State(Frontend {
        root,
        entry,
        script,
    }): State<Frontend>,
    RoutePath(path): RoutePath<String>,
    headers: HeaderMap,
) -> Response {
    if let Some(source) = script(&path) {
        return ([(header::CONTENT_TYPE, "text/javascript")], source).into_response();
    }
    let path = if path == "devtools_app.html" {
        entry.to_owned()
    } else {
        path
    };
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
