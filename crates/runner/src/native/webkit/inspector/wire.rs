mod frontend;

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::Path,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};

use anyhow::{Context, bail};
use browse_core::{CloseReason, DocumentId, DriverError, DriverResult, LoadState};
use futures_util::{SinkExt, StreamExt};
use regex::Regex;
use serde_json::{Value, json};
use tokio::{
    net::UnixStream,
    sync::{Mutex as DomLock, mpsc, oneshot, watch},
    time::{sleep, timeout},
};
use tokio_tungstenite::{WebSocketStream, client_async, tungstenite::Message};

use super::{Events, View, tree::Tree};
use frontend::Frontend;

const OPEN: Duration = Duration::from_secs(5);
const ANSWER: Duration = Duration::from_secs(30);
const ADDRESS: &str = "127.0.0.1:9222";

type Socket = WebSocketStream<UnixStream>;

// A second WebSocket to a WebView can displace the first inspector.
static ATTACHED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
struct Endpoint(String);

impl Drop for Endpoint {
    fn drop(&mut self) {
        ATTACHED.lock().expect("not poisoned").remove(&self.0);
    }
}

async fn open(path: &Path, target: &str) -> anyhow::Result<(Endpoint, Socket, Value)> {
    static SOCKET: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"/socket/[0-9]+/[0-9]+/WebPage").unwrap());
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .unix_socket(path)
        .build()?;
    loop {
        let pages = client
            .get(format!("http://{ADDRESS}/"))
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        for link in SOCKET.find_iter(std::str::from_utf8(&pages)?) {
            let url = format!("ws://{ADDRESS}{}", link.as_str());
            if !ATTACHED.lock().expect("not poisoned").insert(url.clone()) {
                continue;
            }
            let endpoint = Endpoint(url);
            let stream = UnixStream::connect(path).await?;
            let Ok((mut socket, _)) = client_async(&endpoint.0, stream).await else {
                continue;
            };
            if let Some(Ok(Message::Text(text))) = socket.next().await {
                let packet: Value = serde_json::from_str(&text)?;
                let info = &packet["params"]["targetInfo"];
                if packet["method"] == "Target.targetCreated"
                    && info["targetId"] == target
                    && info["type"] == "page"
                    && info["isProvisional"] != true
                {
                    return Ok((endpoint, socket, packet));
                }
            }
            let _ = socket.close(None).await;
        }
        sleep(Duration::from_millis(40)).await;
    }
}

struct Call {
    target: String,
    method: &'static str,
    params: Value,
    answer: oneshot::Sender<DriverResult<Value>>,
}

enum Pending {
    Enable,
    Tree,
    Ready(DocumentId),
    Request(oneshot::Sender<DriverResult<Value>>),
}

#[derive(Clone)]
pub(super) struct Client {
    calls: mpsc::Sender<Call>,
    join: mpsc::Sender<Frontend>,
    pub dom: Arc<DomLock<()>>,
    pub tree: watch::Receiver<Tree>,
}

fn closed() -> DriverError {
    DriverError::Closed(CloseReason::Closed)
}

impl Client {
    pub fn connected(&self) -> bool {
        !self.calls.is_closed()
    }

    pub async fn connect(
        shared: &Path,
        page_id: u64,
        mut stopping: watch::Receiver<bool>,
        view: View,
        events: Arc<Events>,
    ) -> anyhow::Result<Self> {
        let target = format!("page-{page_id}");
        let path = shared.join("devtools.sock");
        let (endpoint, socket, created) = tokio::select! {
            _ = stopping.changed() => bail!("WebKit is shutting down"),
            result = timeout(OPEN, open(&path, &target)) =>
                result.context("WebKit did not list the view for inspection")??,
        };
        let (join, joining) = mpsc::channel(4);
        let (calls, incoming) = mpsc::channel(64);
        let mut connection = Connection::new(target, created, socket, events.clone());
        let mut tree = connection.state.subscribe();
        tokio::spawn(async move {
            if let Err(error) = connection.run(incoming, joining, view, &mut stopping).await {
                tracing::warn!(%error, "WebKit inspector disconnected");
            }
            let _ = connection.detach().await;
            events.close();
            drop(endpoint);
        });
        timeout(OPEN, tree.wait_for(Tree::ready))
            .await
            .context("WebKit did not report the frame tree")??;
        Ok(Self {
            calls,
            join,
            tree,
            dom: Arc::default(),
        })
    }

    pub async fn request(
        &self,
        target: &str,
        method: &'static str,
        params: Value,
    ) -> DriverResult<Value> {
        let (answer, response) = oneshot::channel();
        let call = Call {
            target: target.to_owned(),
            method,
            params,
            answer,
        };
        timeout(ANSWER, async {
            self.calls.send(call).await.map_err(|_| closed())?;
            response.await.map_err(|_| closed())?
        })
        .await
        .map_err(|_| DriverError::Timeout(ANSWER))?
    }
}

// WebInspectorUI enables agents before commit. Only replay to MCP if the new page commits.
#[derive(Default)]
struct Provisional {
    messages: Vec<(String, String)>,
    bytes: usize,
}

impl Provisional {
    fn push(&mut self, target: &str, text: &str) {
        const MAX_BYTES: usize = 4 * 1024 * 1024;
        let size = target.len() + text.len();
        if size > MAX_BYTES {
            return;
        }
        while self.messages.len() >= 512 || self.bytes + size > MAX_BYTES {
            let (page, message) = self.messages.remove(0);
            self.bytes -= page.len() + message.len();
        }
        self.messages.push((target.to_owned(), text.to_owned()));
        self.bytes += size;
    }

    fn take(&mut self, target: &str) -> Vec<String> {
        self.messages
            .extract_if(.., |(page, _)| page == target)
            .map(|(page, message)| {
                self.bytes -= page.len() + message.len();
                message
            })
            .collect()
    }
}

struct Connection {
    provisional: Provisional,
    targets: HashMap<String, Value>,
    enabled: HashSet<(String, String)>,
    ui: Option<Frontend>,
    target: String,
    socket: Socket,
    events: Arc<Events>,
    state: watch::Sender<Tree>,
    next: u64,
    pending: HashMap<u64, Pending>,
}

impl Connection {
    fn new(target: String, created: Value, socket: Socket, events: Arc<Events>) -> Self {
        Self {
            targets: HashMap::from([(target.clone(), created)]),
            enabled: HashSet::new(),
            provisional: Provisional::default(),
            ui: None,
            target,
            socket,
            events,
            state: watch::Sender::new(Tree::default()),
            next: 0,
            pending: HashMap::new(),
        }
    }

    async fn send(&mut self, method: &str, params: Value, pending: Pending) -> anyhow::Result<()> {
        if self.share(&self.target.clone(), method) {
            if let Pending::Request(reply) = pending {
                let _ = reply.send(Ok(Value::Null));
            }
            return Ok(());
        }
        self.next += 1;
        let id = self.next;
        let request = json!({"id":id,"method":method,"params":params});
        let outer = json!({"id":id,"method":"Target.sendMessageToTarget","params":{
            "targetId":self.target,"message":request.to_string()
        }});
        let text = outer.to_string();
        if text.len() >= crate::native::webkit::COMMAND_LIMIT
            && let Pending::Request(reply) = pending
        {
            let _ = reply.send(Err(DriverError::Protocol(
                "WebKit inspector message exceeds 128 KiB".into(),
            )));
            return Ok(());
        }
        self.socket.send(Message::text(text)).await?;
        self.pending.insert(id, pending);
        Ok(())
    }

    async fn enable(&mut self) -> anyhow::Result<()> {
        for method in ["Page.enable", "Runtime.enable"] {
            self.send(method, json!({}), Pending::Enable).await?;
        }
        if self.events.console.receiver_count() > 0 {
            self.send("Console.enable", json!({}), Pending::Enable)
                .await?;
        }
        if self.events.network.receiver_count() > 0 {
            self.send("Network.enable", json!({}), Pending::Enable)
                .await?;
        }
        self.send("Page.getResourceTree", json!({}), Pending::Tree)
            .await
    }

    async fn run(
        &mut self,
        mut calls: mpsc::Receiver<Call>,
        mut joining: mpsc::Receiver<Frontend>,
        mut view: View,
        stopping: &mut watch::Receiver<bool>,
    ) -> anyhow::Result<()> {
        self.enable().await?;
        let mut last = None;
        loop {
            tokio::select! {
                _ = stopping.changed() => return Ok(()),
                client = joining.recv() => {
                    let Some(client) = client else {return Ok(())};
                    self.join(client).await?;
                }
                request = Frontend::next(&mut self.ui) => {
                    match request {
                        Some(request) => self.forward(request).await?,
                        None => self.detach().await?,
                    }
                }
                command = calls.recv() => {
                    let Some(call) = command else { return Ok(()) };
                    if call.target != self.target {
                        let _ = call.answer.send(Err(DriverError::Stale));
                    } else if !call.answer.is_closed() {
                        self.pending.retain(|_, p| !matches!(p, Pending::Request(reply) if reply.is_closed()));
                        self.send(call.method, call.params, Pending::Request(call.answer)).await?;
                    }
                }
                changed = view.changed(), if !self.pending.values().any(|entry| matches!(entry, Pending::Tree)) => {
                    if changed.is_err() { return Ok(()) }
                    let current = view.updates.borrow().iter().find(|w| w.id == view.id)
                        .map(|w| (w.load, w.url.clone()));
                    if current == last { continue; }
                    let Some((loading, url)) = current else { return Ok(()) };
                    self.state.send_modify(|tree| tree.loading(loading, &url, &self.events));
                    last = Some((loading, url));
                    // Inspector has no event for pushState or fragment changes.
                    self.send("Page.getResourceTree", json!({}), Pending::Tree).await?;
                }
                incoming = self.socket.next() => {
                    let Some(incoming) = incoming else { return Ok(()) };
                    let Message::Text(text) = incoming? else { continue };
                    self.packet(serde_json::from_str(&text)?).await?;
                }
            }
        }
    }

    async fn packet(&mut self, mut outer: Value) -> anyhow::Result<()> {
        if let Some(id) = outer["id"].as_u64() {
            if self.pending.contains_key(&id) {
                if outer.get("error").is_some() {
                    self.receive(outer).await?;
                }
            } else {
                self.relay(&mut outer, None);
            }
            return Ok(());
        }
        let params = &outer["params"];
        match outer["method"].as_str() {
            Some("Target.targetCreated") => {
                let info = &params["targetInfo"];
                let id = info["targetId"].as_str().context("missing WebKit target")?;
                self.targets.insert(id.to_owned(), outer.clone());
                if self.ui.is_none() && info["isPaused"] == true {
                    self.reset(None, "Target.resume", json!({"targetId":id}))
                        .await?;
                }
            }
            Some("Target.didCommitProvisionalTarget") if params["oldTargetId"] == self.target => {
                self.forget(&self.target.clone());
                self.target = params["newTargetId"]
                    .as_str()
                    .context("missing WebKit target")?
                    .to_owned();
                let created = self
                    .targets
                    .get_mut(&self.target)
                    .context("unknown WebKit page")?;
                created["params"]["targetInfo"]["isProvisional"] = false.into();
                created["params"]["targetInfo"]["isPaused"] = false.into();
                self.state.send_modify(|tree| {
                    tree.reset(&self.events);
                    tree.target.clone_from(&self.target);
                });
                for text in self.provisional.take(&self.target) {
                    let message: Value = serde_json::from_str(&text)?;
                    if let Some(root) = message["result"].get("root") {
                        self.state.send_modify(|tree| tree.document(root));
                    } else {
                        self.event(&message)?;
                    }
                }
                for (_, pending) in self.pending.drain() {
                    if let Pending::Request(reply) = pending {
                        let _ = reply.send(Err(DriverError::Interrupted {
                            message: "WebKit switched page processes".into(),
                            reattached: true,
                        }));
                    }
                }
                self.enable().await?;
            }
            Some("Target.targetDestroyed") if params["targetId"] == self.target => {
                bail!("WebKit closed the inspected target")
            }
            Some("Target.targetDestroyed") => {
                if let Some(target) = params["targetId"].as_str() {
                    self.forget(target);
                }
            }
            Some("Target.dispatchMessageFromTarget") => {
                let text = params["message"]
                    .as_str()
                    .context("invalid WebKit inspector packet")?;
                let mut message: Value = serde_json::from_str(text)?;
                let target = params["targetId"]
                    .as_str()
                    .context("missing WebKit target")?;
                if target == self.target {
                    if let Some(id) = message["id"].as_u64() {
                        if self.pending.contains_key(&id) {
                            self.receive(message).await?;
                            return Ok(());
                        }
                    } else {
                        self.event(&message)?;
                    }
                } else if let Some(created) = self.targets.get(target)
                    && created["params"]["targetInfo"]["type"] == "page"
                    && created["params"]["targetInfo"]["isProvisional"] == true
                    && self.should_defer(target, &message)
                {
                    self.provisional.push(target, text);
                }
                self.relay(&mut outer, Some(&mut message));
                return Ok(());
            }
            _ => {}
        }
        self.relay(&mut outer, None);
        Ok(())
    }

    fn should_defer(&self, target: &str, message: &Value) -> bool {
        if let Some(id) = message["id"].as_u64() {
            return message["result"].get("root").is_some()
                && self
                    .ui
                    .as_ref()
                    .is_some_and(|ui| ui.requested_document(target, id));
        }
        match message["method"].as_str() {
            Some(
                "Network.requestWillBeSent"
                | "Network.responseReceived"
                | "Network.loadingFinished"
                | "Network.loadingFailed",
            ) => self.events.network.receiver_count() > 0,
            Some("Console.messageAdded") => self.events.console.receiver_count() > 0,
            Some("Runtime.executionContextCreated") => true,
            Some(method) => method.starts_with("Page.") || method.starts_with("DOM."),
            None => false,
        }
    }

    fn event(&self, message: &Value) -> anyhow::Result<()> {
        let method = message["method"]
            .as_str()
            .context("missing WebKit event name")?;
        let params = &message["params"];
        if method.starts_with("Network.") || method.starts_with("Console.") {
            self.events.capture(&self.target, method, params);
        } else {
            self.state
                .send_modify(|tree| tree.event(method, params, &self.events));
        }
        Ok(())
    }

    async fn receive(&mut self, mut message: Value) -> anyhow::Result<()> {
        let Some(id) = message["id"].as_u64() else {
            return Ok(());
        };
        let Some(pending) = self.pending.remove(&id) else {
            return Ok(());
        };
        let result = if let Some(error) = message["error"]["message"].as_str() {
            Err(
                if error.contains("injected script")
                    || error.contains("Could not find object")
                    || error.contains("execution context")
                {
                    DriverError::Stale
                } else {
                    DriverError::Protocol(error.to_owned())
                },
            )
        } else {
            Ok(message["result"].take())
        };
        match pending {
            Pending::Request(answer) => {
                if let Ok(root) = &result
                    && let Some(node) = root.get("root")
                {
                    self.state.send_modify(|tree| tree.document(node));
                }
                let _ = answer.send(result);
            }
            Pending::Enable => {
                result?;
            }
            Pending::Tree => {
                let result = result?;
                let Some(root) = result.get("frameTree") else {
                    bail!("missing WebKit frame tree")
                };
                self.state
                    .send_modify(|tree| tree.refresh(&self.target, root, &self.events));
                let probe = self.state.borrow().probe();
                if let Some((document, context)) = probe {
                    self.send(
                        "Runtime.evaluate",
                        json!({"expression":"document.readyState","contextId":context}),
                        Pending::Ready(document),
                    )
                    .await?;
                }
            }
            Pending::Ready(document) => {
                if let Ok(result) = result {
                    let tree = self.state.borrow();
                    let state = result["result"]["value"].as_str();
                    if matches!(state, Some("interactive" | "complete")) {
                        tree.loaded(document, LoadState::DomContentLoaded, &self.events);
                    }
                    if state == Some("complete") {
                        tree.loaded(document, LoadState::Load, &self.events);
                    }
                }
            }
        }
        Ok(())
    }
}
