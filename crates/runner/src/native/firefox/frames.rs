use std::{sync::Arc, time::Duration};

use browse_bidi::BiDiTransport;
use futures_util::{StreamExt, stream};
use serde::Deserialize;
use serde_json::json;
use tokio::{
    sync::{broadcast, watch},
    time::timeout,
};
use tracing::debug;

use super::Page;
use crate::pages::{Bindings, CALL, DRAG_TARGET, SCRIPT, TYPING};

#[derive(Deserialize)]
struct Frame {
    context: String,
    children: Option<Vec<Frame>>,
}

impl Frame {
    fn contains(&self, id: &str) -> bool {
        self.context == id
            || self
                .children
                .iter()
                .flatten()
                .any(|child| child.contains(id))
    }
}

async fn roots(transport: &dyn BiDiTransport) -> anyhow::Result<Vec<Frame>> {
    let query = transport.send("browsingContext.getTree", json!({}));
    let mut reply = timeout(Duration::from_secs(2), query).await??;
    Ok(serde_json::from_value(reply["contexts"].take())?)
}

pub(super) async fn owner(
    transport: &dyn BiDiTransport,
    context: &str,
    pages: &watch::Receiver<Vec<Page>>,
) -> Option<String> {
    let live = |id: &str| pages.borrow().iter().any(|page| page.id == id);
    if live(context) {
        return Some(context.to_owned());
    }
    let frame = roots(transport)
        .await
        .ok()?
        .into_iter()
        .find(|frame| frame.contains(context) && live(&frame.context))?;
    Some(frame.context)
}

pub(super) async fn install(transport: &dyn BiDiTransport) -> anyhow::Result<()> {
    let names = [CALL, TYPING, DRAG_TARGET];
    let function = format!("({}) => {{ {SCRIPT} }}", names.join(", "));
    let arguments = names.map(|channel| json!({"type":"channel", "value": {"channel":channel}}));
    transport
        .send(
            "script.addPreloadScript",
            json!({
                "functionDeclaration": function, "arguments": arguments, "sandbox": "aperture",
            }),
        )
        .await?;

    // SessionStore may already have restored documents before BiDi attached.
    let mut pending = roots(transport).await?;
    let mut contexts = Vec::new();
    while let Some(frame) = pending.pop() {
        pending.extend(frame.children.unwrap_or_default());
        contexts.push(frame.context);
    }
    let install = stream::iter(contexts).for_each_concurrent(16, |context| {
        let call = transport.send(
            "script.callFunction",
            json!({
                "functionDeclaration": function, "arguments": arguments, "awaitPromise": false,
                "target": {"context": context, "sandbox":"aperture"},
            }),
        );
        async move {
            match call.await {
                Ok(reply) if reply["type"] == "exception" => {
                    debug!(%context, "Firefox rejected the page script")
                }
                Err(error) => debug!(%error, "Firefox document changed before the page script ran"),
                _ => (),
            }
        }
    });
    if timeout(Duration::from_secs(5), install).await.is_err() {
        debug!("Firefox did not finish attaching to restored documents");
    }
    Ok(())
}

pub(super) async fn follow(
    transport: Arc<dyn BiDiTransport>,
    pages: watch::Receiver<Vec<Page>>,
    bindings: Bindings,
) {
    let mut events = transport.events();
    loop {
        let event = match events.recv().await {
            Ok(event) if event.method == "script.message" => event.params,
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => return,
        };
        if let (Some(context), Some(name), Some(payload)) = (
            event["source"]["context"].as_str(),
            event["channel"].as_str(),
            event["data"]["value"].as_str(),
        ) && payload.len() <= 1024 * 1024
            && let Some(target) = owner(transport.as_ref(), context, &pages).await
        {
            bindings.called(target, name, payload);
        }
    }
}
