//! WebKit's Inspector protocol, scoped to one WebView across web-process changes.

mod capture;
mod script;
mod tree;
mod wire;

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use async_trait::async_trait;
use browse_core::{
    Arg, CallOptions, CaptureDriver, CloseReason, ConsoleEvent, DragDelivery, DriverError,
    DriverResult, Eval, Frame, FrameId, Image, KeyEvent, Modifiers, NavigationError,
    NavigationErrorKind, NavigationId, NetworkEvent, PageEvent, PointerEvent, PointerStep, Realm,
    Receiver, RemoteRef, Screenshot, TabDriver, Viewport, World,
};
use serde_json::json;
use tokio::{
    sync::{broadcast, watch},
    time::timeout,
};

use super::{Load, View};

struct Events {
    pages: broadcast::Sender<PageEvent>,
    console: broadcast::Sender<ConsoleEvent>,
    network: broadcast::Sender<NetworkEvent>,
}

impl Events {
    fn page(&self, event: PageEvent) {
        let _ = self.pages.send(event);
    }

    fn close(&self) {
        self.page(PageEvent::Closed(CloseReason::Closed));
        let _ = self.console.send(ConsoleEvent::Closed(CloseReason::Closed));
        let _ = self.network.send(NetworkEvent::Closed(CloseReason::Closed));
    }
}

pub(super) struct Inspector {
    wire: wire::Client,
    view: View,
    events: Arc<Events>,
}

pub(super) async fn attach(
    shared: &Path,
    page_id: u64,
    stopping: watch::Receiver<bool>,
    view: View,
) -> anyhow::Result<Arc<Inspector>> {
    let events = Arc::new(Events {
        pages: broadcast::channel(1024).0,
        console: broadcast::channel(256).0,
        network: broadcast::channel(512).0,
    });
    let wire =
        wire::Client::connect(shared, page_id, stopping, view.clone(), events.clone()).await?;
    Ok(Arc::new(Inspector { wire, view, events }))
}

fn interrupted(error: anyhow::Error) -> DriverError {
    DriverError::Interrupted {
        message: error.to_string(),
        reattached: false,
    }
}

impl Inspector {
    pub(super) fn connected(&self) -> bool {
        self.wire.connected()
    }

    pub(super) async fn inspect(&self, socket: axum::extract::ws::WebSocket) {
        self.wire.inspect(socket).await;
    }

    async fn main(&self) -> DriverResult<Frame> {
        self.frames()
            .await?
            .into_iter()
            .next()
            .ok_or(DriverError::Stale)
    }
}

#[async_trait]
impl TabDriver for Inspector {
    fn events(&self) -> broadcast::Receiver<PageEvent> {
        self.events.pages.subscribe()
    }

    async fn frames(&self) -> DriverResult<Vec<Frame>> {
        let mut state = self.wire.tree.clone();
        let wait = Duration::from_secs(5);
        let frames = timeout(wait, state.wait_for(tree::Tree::ready))
            .await
            .map_err(|_| DriverError::Timeout(wait))?
            .map_err(|_| DriverError::Closed(CloseReason::Closed))?;
        Ok(frames.snapshot())
    }

    async fn navigate(
        &self,
        url: &str,
        referrer: Option<&str>,
    ) -> DriverResult<Option<NavigationId>> {
        if referrer.is_some() {
            return Err(DriverError::Unsupported("navigation referrer"));
        }
        let previous = self.main().await?;
        let id = self.view.navigate(url).await.map_err(interrupted)?;
        let mut views = self.view.updates.clone();
        let mut tree = self.wire.tree.clone();
        loop {
            {
                let views = views.borrow_and_update();
                let view = views
                    .iter()
                    .find(|view| view.id == self.view.id)
                    .ok_or(DriverError::Closed(CloseReason::Closed))?;
                let Some(nav) = view.navigation.as_ref().filter(|nav| nav.id == id) else {
                    return Err(DriverError::Navigation(NavigationError {
                        kind: NavigationErrorKind::Aborted,
                        detail: "another navigation superseded the request".into(),
                    }));
                };
                match nav.phase {
                    Load::Pending | Load::Started => {}
                    Load::Fragment => return Ok(None),
                    Load::Committed | Load::Finished => {
                        if let Some(main) = tree.borrow_and_update().main()
                            && main.document != previous.document
                        {
                            return Ok(Some(NavigationId::from(main.document.0.to_string())));
                        }
                    }
                    Load::Aborted | Load::Failed => {
                        return Err(DriverError::Navigation(NavigationError {
                            kind: if nav.phase == Load::Aborted {
                                NavigationErrorKind::Aborted
                            } else {
                                NavigationErrorKind::Failed
                            },
                            detail: nav
                                .detail
                                .clone()
                                .unwrap_or_else(|| "no document committed".into()),
                        }));
                    }
                }
            }
            tokio::select! {
                changed = views.changed() => changed.map_err(|_| DriverError::Closed(CloseReason::BrowserDisconnected))?,
                changed = tree.changed() => changed.map_err(|_| DriverError::Closed(CloseReason::Closed))?,
            }
        }
    }

    async fn reload(&self, bypass_cache: bool) -> DriverResult<()> {
        let target = self.wire.tree.borrow().target.clone();
        self.wire
            .request(&target, "Page.reload", json!({"ignoreCache":bypass_cache}))
            .await?;
        Ok(())
    }

    async fn traverse_history(&self, delta: i32) -> DriverResult<bool> {
        self.view.traverse(delta).await.map_err(interrupted)
    }

    async fn evaluate(&self, realm: &Realm, expression: &str, opts: CallOptions) -> Eval {
        self.evaluate_script(realm, expression, opts).await
    }

    async fn call(&self, on: &Receiver, function: &str, args: &[Arg], opts: CallOptions) -> Eval {
        self.call_function(on, function, args, opts).await
    }

    async fn release(&self, refs: Vec<RemoteRef>) {
        self.release_handles(refs).await;
    }

    async fn adopt(&self, node: &RemoteRef, world: World) -> DriverResult<RemoteRef> {
        self.adopt_node(node, world).await
    }

    async fn frame_element(&self, frame: &FrameId) -> DriverResult<RemoteRef> {
        self.owner(frame).await
    }

    async fn content_frame(&self, node: &RemoteRef) -> DriverResult<Option<FrameId>> {
        self.content(node).await
    }

    async fn set_files(&self, _: &RemoteRef, _: &[PathBuf]) -> DriverResult<()> {
        Err(DriverError::Unsupported("direct WebKit file input"))
    }

    async fn pointer(&self, _: PointerEvent) -> DriverResult<()> {
        Err(DriverError::Unsupported("inspector pointer"))
    }

    async fn key(&self, _: KeyEvent) -> DriverResult<()> {
        Err(DriverError::Unsupported("inspector key"))
    }

    async fn insert_text(&self, _: &str) -> DriverResult<()> {
        Err(DriverError::Unsupported("inspector text"))
    }

    async fn drag(
        &self,
        _: (f64, f64),
        _: (f64, f64),
        _: &[PointerStep],
        _: Modifiers,
    ) -> DragDelivery {
        DragDelivery::NotSent(DriverError::Unsupported("inspector drag"))
    }

    async fn answer_dialog(&self, _: bool, _: Option<&str>) -> DriverResult<()> {
        Err(DriverError::Unsupported("inspector dialog"))
    }

    fn reports_dialogs(&self) -> bool {
        false
    }

    async fn viewport(&self) -> DriverResult<Viewport> {
        self.metrics().await
    }

    async fn screenshot(&self, shot: Screenshot) -> DriverResult<Image> {
        self.snapshot(shot).await
    }

    fn capture(&self) -> &dyn CaptureDriver {
        self
    }
}
