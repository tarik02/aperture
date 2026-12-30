//! The GTK host identifies the view that owns each toplevel. Its WebPage id is only
//! for attaching the inspector: it changes on a cross-site process swap.
mod frontend;
mod inspector;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Weak},
    time::Duration,
};

use anyhow::{Context, bail};
use aperture_compositor::{Handle, WindowInfo};
use async_trait::async_trait;
use browse_core::TabDriver;
use futures_util::TryStreamExt;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::AsyncWriteExt,
    net::UnixStream,
    sync::{Mutex, broadcast, mpsc, oneshot, watch},
    time::{sleep, timeout},
};

use tokio_util::codec::{FramedRead, LinesCodec};

use super::{Native, Page, Pages, Saved};
use crate::pages::{Along, Bindings, History, Request};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Load {
    Pending,
    Started,
    Committed,
    Finished,
    Fragment,
    Aborted,
    Failed,
}

#[derive(Deserialize)]
struct Navigation {
    id: u64,
    phase: Load,
    detail: Option<String>,
}

#[derive(Deserialize)]
struct Window {
    id: String,
    page: u64,
    load: Load,
    navigation: Option<Navigation>,
    title: String,
    url: String,
    committed: Option<String>,
    opener: Option<String>,
    back: bool,
    forward: bool,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Message {
    Update {
        views: Vec<Window>,
        requests: Vec<Request>,
    },
    Binding {
        target: String,
        binding: String,
        payload: String,
    },
    Download {
        saved: Saved,
    },
    Failure {
        error: String,
    },
    Reply {
        result: Value,
    },
}

struct Command {
    message: Value,
    reply: oneshot::Sender<anyhow::Result<Value>>,
}

#[derive(Clone)]
struct View {
    updates: watch::Receiver<Vec<Window>>,
    commands: mpsc::Sender<Command>,
    id: String,
}

impl View {
    async fn changed(&mut self) -> anyhow::Result<()> {
        self.updates.changed().await?;
        anyhow::ensure!(
            self.updates.borrow().iter().any(|w| w.id == self.id),
            "the view has closed"
        );
        Ok(())
    }

    async fn navigate(&self, url: &str) -> anyhow::Result<u64> {
        call(
            &self.commands,
            json!({"action":"navigate","target":self.id,"url":url}),
        )
        .await?
        .as_u64()
        .context("no WebKit navigation id")
    }

    async fn traverse(&self, delta: i32) -> anyhow::Result<bool> {
        Ok(call(
            &self.commands,
            json!({"action":"traverse","target":self.id,"delta":delta}),
        )
        .await?
            == true)
    }
}

const COMMAND_LIMIT: usize = 128 * 1024;

type Slot = Arc<Mutex<Weak<inspector::Inspector>>>;

struct WebKit {
    stopping: watch::Sender<bool>,
    inspectors: std::sync::Mutex<HashMap<String, Slot>>,
    shared: PathBuf,
    bindings: Bindings,
    commands: mpsc::Sender<Command>,
    views: watch::Receiver<Vec<Window>>,
    pages: watch::Receiver<Pages>,
    requests: watch::Receiver<Vec<Request>>,
    downloads: broadcast::Sender<Saved>,
}

pub(super) async fn connect(
    _: &aperture_runner::Spec,
    shared: &Path,
    compositor: Handle,
) -> anyhow::Result<Arc<dyn Native>> {
    let socket = shared.join("webkit.sock");
    let stream = loop {
        match UnixStream::connect(&socket).await {
            Ok(stream) => break stream,
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
                ) =>
            {
                sleep(Duration::from_millis(40)).await
            }
            Err(err) => return Err(err.into()),
        }
    };
    let (commands, incoming) = mpsc::channel(32);
    let (views, current) = watch::channel(Vec::new());
    let (requests, asked) = watch::channel(Vec::new());
    let (pages, ready) = watch::channel(Pages::default());
    let (downloads, _) = broadcast::channel(128);
    let saved = downloads.clone();
    let bindings = Bindings::default();
    let calls = bindings.clone();
    tokio::spawn(async move {
        if let Err(err) = follow(stream, incoming, views, requests, saved, calls).await {
            tracing::warn!("WebKit host connection ended: {err:#}");
        }
    });
    tokio::spawn(bind(current.clone(), compositor.windows(), pages));
    Ok(Arc::new(WebKit {
        stopping: watch::channel(false).0,
        inspectors: Default::default(),
        shared: shared.to_owned(),
        bindings,
        commands,
        views: current,
        pages: ready,
        requests: asked,
        downloads,
    }))
}

async fn follow(
    stream: UnixStream,
    mut commands: mpsc::Receiver<Command>,
    views: watch::Sender<Vec<Window>>,
    requests: watch::Sender<Vec<Request>>,
    downloads: broadcast::Sender<Saved>,
    bindings: Bindings,
) -> anyhow::Result<()> {
    let (reader, mut writer) = stream.into_split();
    let mut messages = FramedRead::new(reader, LinesCodec::new_with_max_length(32 * 1024 * 1024));
    let mut pending = None;
    loop {
        tokio::select! {
            command = commands.recv(), if pending.is_none() => {
                let Some(command) = command else { break };
                let mut encoded = serde_json::to_vec(&command.message)?;
                encoded.push(b'\n');
                writer.write_all(&encoded).await?;
                pending = Some(command.reply);
            }
            next = messages.try_next() => {
                let Some(line) = next? else { break };
                let result = match serde_json::from_str::<Message>(&line)? {
                    Message::Update { views: list, requests: open } => {
                        views.send_replace(list);
                        requests.send_if_modified(|previous| {
                            if *previous == open { return false; }
                            *previous = open;
                            true
                        });
                        continue;
                    }
                    Message::Binding { target, binding, payload } => {
                        bindings.called(target, &binding, &payload);
                        continue;
                    }
                    Message::Download {saved} => {let _ = downloads.send(saved); continue; }
                    Message::Failure { error } => Err(anyhow::Error::msg(error)),
                    Message::Reply { result } => Ok(result),
                };
                let _ = pending.take().context("unexpected reply from WebKit")?.send(result);
            }
        }
    }
    Ok(())
}

async fn bind(
    mut views: watch::Receiver<Vec<Window>>,
    mut windows: watch::Receiver<Vec<WindowInfo>>,
    pages: watch::Sender<Pages>,
) {
    loop {
        let next = {
            let shown = windows.borrow_and_update();
            views
                .borrow_and_update()
                .iter()
                .filter_map(|view| {
                    let label = format!("me.aperture.{}", view.id);
                    let mut matched = shown.iter().filter(|w| w.app_id == label);
                    let window = matched.next()?.id;
                    if matched.next().is_some() {
                        return None;
                    }
                    Some(Page {
                        id: view.id.clone(),
                        window,
                        title: view.title.clone(),
                        url: view.committed.as_ref().unwrap_or(&view.url).clone(),
                        opener: view.opener.clone(),
                        history: History {
                            back: view.back,
                            forward: view.forward,
                        },
                    })
                })
                .collect()
        };
        pages.send_if_modified(|old| {
            if old.bound == next {
                return false;
            }
            old.bound = next;
            true
        });
        tokio::select! {
            changed = views.changed() => if changed.is_err() { break },
            changed = windows.changed() => if changed.is_err() { break },
        }
    }
}

async fn call(commands: &mpsc::Sender<Command>, message: Value) -> anyhow::Result<Value> {
    let (reply, result) = oneshot::channel();
    timeout(Duration::from_secs(10), async {
        commands
            .send(Command { message, reply })
            .await
            .context("WebKit host is gone")?;
        result.await.context("WebKit did not answer")?
    })
    .await
    .context("WebKit took too long to answer")?
}

#[async_trait]
impl Native for WebKit {
    fn downloads(&self) -> broadcast::Receiver<Saved> {
        self.downloads.subscribe()
    }

    fn pages(&self) -> watch::Receiver<Pages> {
        self.pages.clone()
    }
    fn bindings(&self) -> &Bindings {
        &self.bindings
    }
    fn requests(&self) -> Option<watch::Receiver<Vec<Request>>> {
        Some(self.requests.clone())
    }
    async fn open(&self) -> anyhow::Result<String> {
        let id = call(&self.commands, json!({"action":"open"}))
            .await?
            .as_str()
            .context("no WebKit view")?
            .to_owned();
        let mut pages = self.pages.clone();
        timeout(
            Duration::from_secs(10),
            pages.wait_for(|pages| pages.bound.iter().any(|page| page.id == id)),
        )
        .await
        .context("WebKit did not map the new window")??;
        Ok(id)
    }
    async fn close(&self, id: &str) -> anyhow::Result<()> {
        call(&self.commands, json!({"action":"close","target":id})).await?;
        Ok(())
    }
    async fn navigate(&self, id: &str, url: &str) -> anyhow::Result<()> {
        call(
            &self.commands,
            json!({"action":"navigate","target":id,"url":url}),
        )
        .await?;
        Ok(())
    }
    async fn go(&self, id: &str, along: Along) -> anyhow::Result<()> {
        let action = match along {
            Along::Back => "back",
            Along::Forward => "forward",
            Along::Reload => "reload",
        };
        call(&self.commands, json!({"action":action,"target":id})).await?;
        Ok(())
    }
    fn inspector(self: Arc<Self>, spec: &aperture_runner::Spec) -> anyhow::Result<axum::Router> {
        frontend::routes(self, spec)
    }
    async fn attach(&self, id: &str) -> anyhow::Result<Arc<dyn TabDriver>> {
        Ok(self.inspector_for(id).await?)
    }
    async fn answer(&self, id: u64, files: Vec<PathBuf>) -> anyhow::Result<bool> {
        Ok(call(
            &self.commands,
            json!({"action":"answer","id":id,"files":files}),
        )
        .await?
            == true)
    }
    async fn shutdown(&self) -> anyhow::Result<()> {
        self.stopping.send_replace(true);
        if timeout(Duration::from_secs(2), self.stopping.closed())
            .await
            .is_err()
        {
            tracing::warn!("WebKit inspectors did not detach in time");
        }
        call(&self.commands, json!({"action":"shutdown"})).await?;
        Ok(())
    }
}

impl WebKit {
    async fn inspector_for(&self, id: &str) -> anyhow::Result<Arc<inspector::Inspector>> {
        let page = || {
            self.views
                .borrow()
                .iter()
                .find(|view| view.id == id)
                .map(|view| view.page)
                .context("the WebKit view closed")
        };
        let stopping = self.stopping.subscribe();
        anyhow::ensure!(!*stopping.borrow(), "WebKit is shutting down");
        page()?;
        let slot = {
            let mut inspectors = self.inspectors.lock().expect("not poisoned");
            let views = self.views.borrow();
            inspectors.retain(|id, _| views.iter().any(|view| view.id == *id));
            inspectors.entry(id.to_owned()).or_default().clone()
        };
        let mut attached = slot.lock().await;
        if let Some(active) = attached.upgrade().filter(|i| i.connected()) {
            return Ok(active);
        }
        for _ in 0..3 {
            let current = page()?;
            let result = inspector::attach(
                &self.shared,
                current,
                stopping.clone(),
                View {
                    updates: self.views.clone(),
                    commands: self.commands.clone(),
                    id: id.into(),
                },
            )
            .await;
            if page()? == current {
                let inspector = result?;
                *attached = Arc::downgrade(&inspector);
                return Ok(inspector);
            }
        }
        bail!("the WebKit view kept navigating")
    }
}
