//! What a session shows, for whoever only looks at it, as a list of sessions does: its
//! tabs, a picture of each, and their pages' icons. While the session runs, its runner
//! tells; while it rests, what it kept as it was suspended does.
//!
//! Looking is no use of a session: it wakes none that sleeps, and keeps none awake.

use std::{path::PathBuf, sync::Arc};

use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::get,
};
use tracing::{debug, warn};

use crate::sessions::{self, Sessions};

/// The routes, below the path of each session. They are answered here and not by the
/// session's own routes, which wake a session that sleeps.
pub fn router(sessions: Arc<Sessions>) -> Router {
    let at = |rest: &str| format!("{}{rest}", sessions::path("{id}"));
    Router::new()
        .route(
            &at("/preview.png"),
            // What it showed as it last rested, whether it runs since or not: its tabs tell
            // what it shows now.
            get(
                |State(sessions): State<Arc<Sessions>>, Path(id): Path<String>| async move {
                    kept(
                        &sessions,
                        &id,
                        Picture::Png(aperture_runner::PREVIEW.into()),
                    )
                },
            ),
        )
        .route(
            &at("/previews"),
            get(
                |State(sessions): State<Arc<Sessions>>,
                 Path(id): Path<String>,
                 uri: Uri,
                 headers: HeaderMap| async move {
                    shown(&sessions, &id, &uri, &headers, Picture::Tabs).await
                },
            ),
        )
        .route(
            &at("/previews/{tab}"),
            get(
                |State(sessions): State<Arc<Sessions>>,
                 Path((id, tab)): Path<(String, u32)>,
                 uri: Uri,
                 headers: HeaderMap| async move {
                    let file = PathBuf::from(aperture_runner::PREVIEWS).join(format!("{tab}.png"));
                    shown(&sessions, &id, &uri, &headers, Picture::Png(file)).await
                },
            ),
        )
        .route(
            &at("/previews/{tab}/favicon"),
            get(
                |State(sessions): State<Arc<Sessions>>,
                 Path((id, tab)): Path<(String, u32)>,
                 uri: Uri,
                 headers: HeaderMap| async move {
                    shown(&sessions, &id, &uri, &headers, Picture::Icon(tab)).await
                },
            ),
        )
        .layer(axum::middleware::map_response(aperture_gateway::inert))
        .with_state(sessions)
}

/// What the session shows: its runner's answer at the same route where it runs, and what
/// it kept otherwise. A runner that does not answer, as one that is stopping, is taken
/// for one at rest.
async fn shown(
    sessions: &Sessions,
    id: &str,
    uri: &Uri,
    headers: &HeaderMap,
    kept_as: Picture,
) -> Response {
    if let Ok(live) = sessions.running_live(id) {
        // The runner's routes are the session's own, below where the session is.
        let rest = uri
            .path()
            .strip_prefix(&sessions::path(id))
            .unwrap_or_default();
        match aperture_gateway::look(&live.socket, rest, headers).await {
            Ok(answer) => return answer,
            Err(err) => {
                debug!(session = %id, "a running session did not tell what it shows: {err:#}")
            }
        }
    }
    kept(sessions, id, kept_as)
}

/// What is asked of what a session's runner kept of it when it was last suspended.
enum Picture {
    /// A picture, below where the runner keeps what it keeps.
    Png(PathBuf),
    /// What tells of the pictures of its tabs.
    Tabs,
    /// The icon of a tab's page.
    Icon(u32),
}

/// What a session kept of itself as it was last suspended.
fn kept(sessions: &Sessions, id: &str, asked: Picture) -> Response {
    let previews = std::path::Path::new(aperture_runner::PREVIEWS);
    let read = |below: &std::path::Path| sessions.kept(id, below);
    let found = match &asked {
        Picture::Png(file) => read(file).map(|png| png.map(|png| ("image/png".to_owned(), png))),
        Picture::Tabs => read(&previews.join(aperture_runner::TABS_KEPT))
            .map(|told| told.map(|told| ("application/json".to_owned(), told))),
        // What kind of picture it is was told when it was kept.
        Picture::Icon(tab) => read(&previews.join(aperture_runner::TABS_KEPT)).and_then(|told| {
            let kind = told
                .and_then(|told| serde_json::from_slice::<aperture_runner::KeptTabs>(&told).ok())
                .and_then(|told| told.tabs.into_iter().find(|kept| kept.tab == *tab))
                .and_then(|kept| kept.icon);
            let Some(kind) = kind else {
                return Ok(None);
            };
            let icon = read(&previews.join(format!("{tab}.icon")))?;
            Ok(icon.map(|icon| (kind, icon)))
        }),
    };
    match found {
        Ok(Some((kind, bytes))) => {
            let mut told = vec![
                (header::CONTENT_TYPE, kind),
                (header::CACHE_CONTROL, "no-cache".to_owned()),
            ];
            if matches!(asked, Picture::Icon(_)) {
                // An icon is drawn, with styles of its own where it is a drawing.
                told.push((
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox".to_owned(),
                ));
            }
            let mut answer = bytes.into_response();
            for (name, value) in told {
                match header::HeaderValue::try_from(value) {
                    Ok(value) => {
                        answer.headers_mut().insert(name, value);
                    }
                    Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                }
            }
            answer
        }
        Ok(None) | Err(sessions::Error::Store(_)) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            warn!(session = %id, "what the session kept of itself is not read: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}
