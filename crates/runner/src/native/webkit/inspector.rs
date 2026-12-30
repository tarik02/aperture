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
    DriverResult, Eval, Frame, FrameId, Image, KeyEvent, Modifiers, NavigationId, NetworkEvent,
    PageEvent, PointerEvent, PointerStep, Realm, Receiver, RemoteRef, Screenshot, TabDriver,
    Viewport, World, is_fragment_change,
};
use serde_json::json;
use tokio::{
    sync::{broadcast, watch},
    time::timeout,
};

use super::View;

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
        let mut events = self.events();
        self.view.navigate(url).await.map_err(interrupted)?;
        if is_fragment_change(&previous.url, url) {
            return Ok(None);
        }
        loop {
            match events.recv().await {
                Ok(PageEvent::Committed {
                    frame, navigation, ..
                }) if self
                    .wire
                    .tree
                    .borrow()
                    .main()
                    .is_some_and(|main| main.id == frame) =>
                {
                    return Ok(navigation);
                }
                Ok(PageEvent::UrlChanged {
                    frame,
                    url: changed,
                }) if frame == previous.id && changed == url => return Ok(None),
                Ok(PageEvent::Closed(reason)) => return Err(DriverError::Closed(reason)),
                Err(_) => return Err(DriverError::Closed(CloseReason::BrowserDisconnected)),
                _ => {}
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
