use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
    time::Duration,
};

use anyhow::ensure;
use aperture_compositor::{Handle, Viewport, WindowId, WindowInfo};
use browse_bidi::BiDiTransport;
use futures_util::future::join_all;
use serde::Deserialize;
use serde_json::json;
use tokio::{
    sync::{broadcast, watch},
    time::{sleep, timeout},
};
use tracing::debug;

use super::{Page, Pages, identity};
use crate::pages::History;

type Labels = BTreeMap<WindowId, Option<u64>>;
type Bindings = BTreeMap<WindowId, Owner>;

#[derive(Clone)]
struct Owner {
    context: String,
    tab: u64,
}

fn labels(windows: &[WindowInfo], prefix: &str) -> Labels {
    let mut seen = BTreeMap::new();
    let mut labels = Labels::new();
    for window in windows.iter().filter(|w| w.parent.is_none()) {
        let mut tab = window
            .title
            .strip_prefix(prefix)
            .and_then(|title| title.split_once(']'))
            .and_then(|(id, _)| id.parse().ok());
        if let Some(id) = tab
            && let Some(other) = seen.insert(id, window.id)
        {
            labels.insert(other, None);
            tab = None;
        }
        labels.insert(window.id, tab);
    }
    labels
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    context: String,
    original_opener: Option<String>,
    url: String,
}

async fn tree(transport: &dyn BiDiTransport) -> anyhow::Result<Vec<Context>> {
    let mut reply = transport
        .send("browsingContext.getTree", json!({"maxDepth": 0}))
        .await?;
    Ok(serde_json::from_value(reply["contexts"].take())?)
}

async fn details(transport: &dyn BiDiTransport, context: &str) -> Option<(String, History)> {
    let query = transport.send("script.evaluate", json!({
        "target": {"context": context, "sandbox": browse_bidi::sandbox_name()},
        "awaitPromise": false,
        "expression": "[document.title, globalThis.navigation?.canGoBack || (history.length > 1 && !globalThis.navigation?.canGoForward), globalThis.navigation?.canGoForward ?? false]"
    }));
    let result = timeout(Duration::from_millis(500), query)
        .await
        .ok()?
        .ok()?;
    let values = &result["result"]["value"];
    Some((
        values[0]["value"].as_str()?.to_owned(),
        History {
            back: values[1]["value"].as_bool()?,
            forward: values[2]["value"].as_bool()?,
        },
    ))
}

async fn bind(
    transport: &dyn BiDiTransport,
    compositor: &Handle,
    viewport: Viewport,
    labels: &Labels,
    bindings: &mut Bindings,
    contexts: &mut Vec<Context>,
) -> anyhow::Result<()> {
    if labels.len() != contexts.len()
        || labels.len() == bindings.len()
        || labels.values().any(Option::is_none)
    {
        return Ok(());
    }
    let initial: BTreeSet<_> = contexts.iter().map(|c| c.context.clone()).collect();
    let mut unknown = initial.clone();
    for owner in bindings.values() {
        ensure!(
            unknown.remove(&owner.context),
            "Firefox context inventory changed"
        );
    }
    let pending: Vec<_> = labels
        .keys()
        .filter(|id| !bindings.contains_key(id))
        .copied()
        .collect();
    let matched = identity::identify(transport, compositor, viewport, &pending, &unknown).await?;
    *contexts = tree(transport).await?;
    let mut navigated = false;
    for context in contexts.iter() {
        if unknown.contains(&context.context)
            && context.url == "chrome://browser/content/blanktab.html"
        {
            transport
                .send(
                    "browsingContext.navigate",
                    json!({
                        "context": context.context, "url": "about:blank", "wait": "complete"
                    }),
                )
                .await?;
            navigated = true;
        }
    }
    if navigated {
        *contexts = tree(transport).await?;
    }
    ensure!(
        initial == contexts.iter().map(|c| c.context.clone()).collect(),
        "Firefox context inventory changed"
    );
    for (window, context) in matched {
        let tab = labels[&window].expect("only singleton windows are staged");
        bindings.insert(window, Owner { tab, context });
    }
    Ok(())
}

fn prune_windows(bindings: &mut Bindings, labels: &Labels, pages: &watch::Sender<Pages>) {
    bindings.retain(|id, owner| labels.get(id) == Some(&Some(owner.tab)));
    prune_pages(pages, bindings, |_| true);
}

fn prune_contexts(bindings: &mut Bindings, contexts: &[Context], pages: &watch::Sender<Pages>) {
    bindings.retain(|_, owner| contexts.iter().any(|c| c.context == owner.context));
    prune_pages(pages, bindings, |id| {
        contexts.iter().any(|c| c.context == id)
    });
}

fn prune_pages(pages: &watch::Sender<Pages>, bindings: &Bindings, live: impl Fn(&str) -> bool) {
    pages.send_if_modified(|pages| {
        let before = (pages.bound.len(), pages.unbound.len());
        pages.bound.retain(|page| {
            let bound = bindings
                .get(&page.window)
                .is_some_and(|owner| owner.context == page.id);
            if !bound {
                pages.unbound.insert(page.id.clone());
            }
            bound
        });
        pages.unbound.retain(|id| live(id));
        before != (pages.bound.len(), pages.unbound.len())
    });
}

async fn refresh(
    transport: &dyn BiDiTransport,
    compositor: &Handle,
    viewport: Viewport,
    labels: &Labels,
    mut bindings: Bindings,
    published: &watch::Sender<Pages>,
) -> anyhow::Result<(Bindings, Vec<Page>)> {
    let mut contexts = tree(transport).await?;
    prune_contexts(&mut bindings, &contexts, published);
    let bind = bind(
        transport,
        compositor,
        viewport,
        labels,
        &mut bindings,
        &mut contexts,
    );
    if let Err(error) = timeout(Duration::from_secs(5), bind)
        .await
        .unwrap_or_else(|e| Err(e.into()))
    {
        debug!(%error, "Firefox windows not yet settled");
    }
    let previous = published.borrow().bound.clone();
    let pages = contexts.into_iter().filter_map(|context| {
        let (&window, _) = bindings
            .iter()
            .find(|(_, owner)| owner.context == context.context)?;
        let old = previous
            .iter()
            .find(|page| page.id == context.context && page.url == context.url);
        Some(async move {
            let (title, history) = details(transport, &context.context)
                .await
                .or_else(|| old.map(|page| (page.title.clone(), page.history)))
                .unwrap_or_default();
            Page {
                id: context.context,
                window,
                title,
                url: context.url,
                opener: context.original_opener,
                history,
            }
        })
    });
    let pages = join_all(pages).await;
    Ok((bindings, pages))
}

pub(super) async fn follow(
    transport: Arc<dyn BiDiTransport>,
    compositor: Handle,
    viewport: Viewport,
    nonce: String,
    pages: watch::Sender<Pages>,
) {
    let mut events = transport.events();
    let mut windows = compositor.windows();
    let prefix = format!("[{nonce}:");
    let mut bindings = Bindings::new();
    'refresh: loop {
        let before = labels(&windows.borrow_and_update(), &prefix);
        prune_windows(&mut bindings, &before, &pages);
        let update = refresh(
            transport.as_ref(),
            &compositor,
            viewport,
            &before,
            bindings.clone(),
            &pages,
        );
        let update = timeout(Duration::from_secs(8), update);
        tokio::pin!(update);
        let mut done = false;
        let mut dirty = false;
        let retry = sleep(Duration::from_secs(3));
        tokio::pin!(retry);
        loop {
            tokio::select! {
                _ = pages.closed() => return,
                _ = &mut retry, if done => continue 'refresh,
                result = &mut update, if !done => {
                    match result {
                        Ok(Ok((verified, next))) => {
                            if before != labels(&windows.borrow(), &prefix) { continue 'refresh; }
                            bindings = verified;
                            pages.send_if_modified(|old| {
                                if old.bound == next { return false; }
                                old.unbound.retain(|id| !next.iter().any(|page| page.id == *id));
                                old.bound = next;
                                true
                            });
                        }
                        Ok(Err(error)) => debug!(%error, "Firefox inventory unavailable"),
                        Err(_) => debug!("Firefox window inventory timed out"),
                    }
                    done = true;
                }
                changed = windows.changed() => {
                    if changed.is_err() { break 'refresh; }
                    if done || before != labels(&windows.borrow(), &prefix) { continue 'refresh; }
                }
                message = events.recv() => match message {
                    Ok(event) if event.method == "browsingContext.contextDestroyed" && event.params["parent"].is_null() => {
                        bindings.retain(|_, owner| event.params["context"] != owner.context);
                        prune_pages(&pages, &bindings, |id| event.params["context"] != id);
                        continue 'refresh;
                    }
                    Ok(event) if matches!(event.method.as_str(),
                        "browsingContext.contextCreated" | "browsingContext.navigationCommitted" |
                        "browsingContext.historyUpdated" | "browsingContext.fragmentNavigated" |
                        "browsingContext.load"
                    ) => dirty = true,
                    Ok(_) => (),
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        bindings.clear();
                        prune_pages(&pages, &bindings, |_| true);
                        continue 'refresh;
                    }
                    Err(broadcast::error::RecvError::Closed) => break 'refresh,
                },
            }
            if done && dirty {
                continue 'refresh;
            }
        }
    }
    pages.send_replace(Pages::default());
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: WindowId = WindowId(1);
    const B: WindowId = WindowId(2);

    fn published() -> (Bindings, watch::Sender<Pages>) {
        let owner = |tab, id: &str| Owner {
            tab,
            context: id.into(),
        };
        let bindings = Bindings::from([(A, owner(11, "a")), (B, owner(22, "b"))]);
        let pages = bindings
            .iter()
            .map(|(&window, owner)| Page {
                window,
                id: owner.context.clone(),
                title: String::new(),
                url: String::new(),
                opener: None,
                history: History::default(),
            })
            .collect();
        (
            bindings,
            watch::Sender::new(Pages {
                bound: pages,
                ..Pages::default()
            }),
        )
    }

    fn assert_only_b(bindings: &Bindings, pages: &[Page]) {
        assert_eq!(bindings.len(), 1);
        assert_eq!(bindings[&B].context, "b");
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].id, "b");
    }

    #[test]
    fn changed_or_withdrawn_label_releases_the_same_window_for_rebinding() {
        for label in [Some(33), None] {
            let (mut bindings, pages) = published();
            let labels = Labels::from([(A, label), (B, Some(22))]);
            prune_windows(&mut bindings, &labels, &pages);
            assert_only_b(&bindings, &pages.borrow().bound);
            assert!(pages.borrow().unbound.contains("a"));
        }
    }

    #[test]
    fn missing_context_releases_a_still_labeled_window() {
        let (mut bindings, pages) = published();
        let context = |id: &str| Context {
            context: id.into(),
            original_opener: None,
            url: String::new(),
        };
        prune_contexts(&mut bindings, &[context("b"), context("c")], &pages);
        assert_only_b(&bindings, &pages.borrow().bound);
        assert!(pages.borrow().unbound.is_empty());
    }
}
