use std::{
    collections::{BTreeSet, HashMap},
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
    sync::{mpsc, oneshot, watch},
    time::{sleep, timeout},
};
use tokio_tungstenite::{WebSocketStream, client_async, tungstenite::Message};

use super::{Events, View, tree::Tree};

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

async fn open(path: &Path, target: &str) -> anyhow::Result<(Endpoint, Socket)> {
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
                    return Ok((endpoint, socket));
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
    pub tree: watch::Receiver<Tree>,
}

fn closed() -> DriverError {
    DriverError::Closed(CloseReason::Closed)
}

impl Client {
    pub async fn connect(
        shared: &Path,
        page_id: u64,
        view: View,
        events: Arc<Events>,
    ) -> anyhow::Result<Self> {
        let target = format!("page-{page_id}");
        let (endpoint, socket) = timeout(OPEN, open(&shared.join("devtools.sock"), &target))
            .await
            .context("WebKit did not list the view for inspection")??;
        let (calls, incoming) = mpsc::channel(64);
        let (state, mut tree) = watch::channel(Tree::default());
        tokio::spawn(async move {
            let mut connection = Connection {
                target,
                socket,
                events: events.clone(),
                state,
                next: 0,
                pending: HashMap::new(),
            };
            if let Err(error) = connection.run(incoming, view).await {
                tracing::warn!(%error, "WebKit inspector disconnected");
            }
            events.close();
            drop(endpoint);
        });
        timeout(OPEN, tree.wait_for(Tree::ready))
            .await
            .context("WebKit did not report the frame tree")??;
        Ok(Self { calls, tree })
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

struct Connection {
    target: String,
    socket: Socket,
    events: Arc<Events>,
    state: watch::Sender<Tree>,
    next: u64,
    pending: HashMap<u64, Pending>,
}

impl Connection {
    async fn send(&mut self, method: &str, params: Value, pending: Pending) -> anyhow::Result<()> {
        self.next += 1;
        let id = self.next;
        let request = json!({"id":id,"method":method,"params":params});
        let outer = json!({"id":id,"method":"Target.sendMessageToTarget","params":{
            "targetId":self.target,"message":request.to_string()
        }});
        let text = outer.to_string();
        if text.len() >= 128 * 1024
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

    async fn run(&mut self, mut calls: mpsc::Receiver<Call>, mut view: View) -> anyhow::Result<()> {
        self.enable().await?;
        let mut last: Option<(bool, String)> = None;
        loop {
            tokio::select! {
                command = calls.recv() => {
                    let Some(call) = command else { return Ok(()) };
                    if call.target != self.target {
                        let _ = call.answer.send(Err(DriverError::Stale));
                    } else if (call.method == "Console.disable" && self.events.console.receiver_count() > 0)
                        || (call.method == "Network.disable" && self.events.network.receiver_count() > 0) {
                        let _ = call.answer.send(Ok(Value::Null));
                    } else if !call.answer.is_closed() {
                        self.pending.retain(|_, p| !matches!(p, Pending::Request(reply) if reply.is_closed()));
                        self.send(call.method, call.params, Pending::Request(call.answer)).await?;
                    }
                }
                changed = view.changed(), if !self.pending.values().any(|entry| matches!(entry, Pending::Tree)) => {
                    if changed.is_err() { return Ok(()) }
                    let current = view.updates.borrow().iter().find(|w| w.id == view.id)
                        .map(|w| (w.loading, w.url.clone()));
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
                    let mut outer: Value = serde_json::from_str(&text)?;
                    let params = &outer["params"];
                    match outer["method"].as_str() {
                        Some("Target.didCommitProvisionalTarget") if params["oldTargetId"] == self.target => {
                            self.target = params["newTargetId"].as_str().context("missing WebKit target")?.to_owned();
                            self.state.send_modify(|tree| tree.reset(&self.events));
                            for (_, pending) in self.pending.drain() {
                                if let Pending::Request(reply) = pending {
                                    let _ = reply.send(Err(DriverError::Interrupted {
                                        message: "WebKit switched page processes".into(), reattached: true,
                                    }));
                                }
                            }
                            self.enable().await?;
                        }
                        Some("Target.targetDestroyed") if params["targetId"] == self.target => return Ok(()),
                        Some("Target.dispatchMessageFromTarget") if params["targetId"] == self.target => {
                            let message = params["message"].as_str().context("invalid WebKit inspector packet")?;
                            self.receive(serde_json::from_str(message)?).await?;
                        }
                        None if outer.get("error").is_some() => self.receive(outer.take()).await?,
                        _ => {}
                    }
                }
            }
        }
    }

    async fn receive(&mut self, mut message: Value) -> anyhow::Result<()> {
        let Some(id) = message["id"].as_u64() else {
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
                    self.state.send_modify(|tree| {
                        tree.owners.clear();
                        tree.nodes(node);
                    });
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
