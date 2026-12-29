use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::ensure;
use browse_bidi::BiDiTransport;
use serde::Deserialize;
use serde_json::json;
use tokio::{
    sync::{broadcast, watch},
    time::timeout,
};

use super::Page;
use crate::pages::Request;

#[derive(Deserialize)]
struct Dialog {
    context: String,
    element: Element,
    multiple: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Element {
    shared_id: String,
}

struct Picker {
    request: Request,
    dialog: Dialog,
}

#[derive(Default)]
pub(super) struct Pickers {
    pending: Mutex<Vec<Picker>>,
    requests: watch::Sender<Vec<Request>>,
}

impl Pickers {
    pub(super) fn requests(&self) -> watch::Receiver<Vec<Request>> {
        self.requests.subscribe()
    }

    fn change<T>(&self, change: impl FnOnce(&mut Vec<Picker>) -> T) -> T {
        let mut pending = self.pending.lock().expect("not poisoned");
        let result = change(&mut pending);
        self.requests.send_if_modified(|requests| {
            if requests
                .iter()
                .eq(pending.iter().map(|picker| &picker.request))
            {
                return false;
            }
            *requests = pending
                .iter()
                .map(|picker| picker.request.clone())
                .collect();
            true
        });
        result
    }

    pub(super) async fn answer(
        &self,
        transport: &dyn BiDiTransport,
        id: u64,
        files: Vec<PathBuf>,
    ) -> anyhow::Result<bool> {
        let dialog = self.change(|pending| {
            let index = pending.iter().position(|picker| picker.request.id == id)?;
            Some(pending.remove(index).dialog)
        });
        let Some(dialog) = dialog else {
            return Ok(false);
        };
        ensure!(
            dialog.multiple || files.len() <= 1,
            "this field takes one file"
        );
        if !files.is_empty() {
            transport
                .send(
                    "input.setFiles",
                    json!({
                        "context": dialog.context,
                        "element": {"sharedId": dialog.element.shared_id},
                        "files": files,
                    }),
                )
                .await?;
        }
        Ok(true)
    }

    pub(super) async fn follow(
        self: Arc<Self>,
        transport: Arc<dyn BiDiTransport>,
        mut pages: watch::Receiver<Vec<Page>>,
    ) {
        let mut events = transport.events();
        let mut next = 0;
        loop {
            let event = tokio::select! {
                changed = pages.changed() => {
                    if changed.is_err() { break; }
                    self.change(|pending| pending.retain(|p| pages.borrow().iter().any(|page| page.id == p.request.target)));
                    continue;
                }
                event = events.recv() => match event {
                    Ok(event) => event,
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        self.change(Vec::clear);
                        continue;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            };
            match event.method.as_str() {
                "input.fileDialogOpened" => {
                    let Ok(dialog) = serde_json::from_value::<Dialog>(event.params) else {
                        continue;
                    };
                    let Some(target) = owner(transport.as_ref(), &dialog.context, &pages).await
                    else {
                        continue;
                    };
                    next += 1;
                    let request = Request {
                        id: next,
                        target,
                        multiple: dialog.multiple,
                    };
                    self.change(|pending| {
                        pending.retain(|p| p.request.target != request.target);
                        pending.push(Picker { request, dialog });
                    });
                }
                "browsingContext.contextDestroyed" | "browsingContext.navigationCommitted" => {
                    let context = &event.params["context"];
                    self.change(|pending| {
                        pending.retain(|p| {
                            context != &p.dialog.context && context != &p.request.target
                        })
                    });
                }
                _ => (),
            }
        }
        self.change(Vec::clear);
    }
}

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

async fn owner(
    transport: &dyn BiDiTransport,
    context: &str,
    pages: &watch::Receiver<Vec<Page>>,
) -> Option<String> {
    let live = |id: &str| pages.borrow().iter().any(|page| page.id == id);
    if live(context) {
        return Some(context.to_owned());
    }
    let query = transport.send("browsingContext.getTree", json!({}));
    let mut reply = timeout(Duration::from_secs(2), query).await.ok()?.ok()?;
    let roots = serde_json::from_value::<Vec<Frame>>(reply["contexts"].take()).ok()?;
    let frame = roots
        .into_iter()
        .find(|frame| frame.contains(context) && live(&frame.context))?;
    Some(frame.context)
}
