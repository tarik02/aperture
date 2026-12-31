//! The WebInspectorUI client of a WebView's Inspector connection.
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

use axum::extract::ws::{Message as Frame, WebSocket};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Mutex, OwnedMutexGuard, mpsc};
use tokio_tungstenite::tungstenite::Message;

use super::{Client, Connection};

#[cfg(test)]
mod tests;

const LIMIT: usize = 1024;

#[derive(Deserialize)]
struct Command {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

impl Command {
    fn parse(text: &str) -> Option<Self> {
        let cmd: Command = serde_json::from_str(text).ok()?;
        (cmd.method.len() <= 128 && !cmd.method.contains('\0')).then_some(cmd)
    }
}

pub(super) struct Request {
    outer: Command,
    inner: Option<Command>,
    document: Option<OwnedMutexGuard<()>>,
}

struct Response {
    target: String,
    id: u64,
    document: Option<OwnedMutexGuard<()>>,
}

pub(super) struct Frontend {
    incoming: mpsc::Receiver<Request>,
    waiting: Option<Request>,
    dom: Arc<Mutex<()>>,
    outgoing: mpsc::Sender<String>,
    outer: HashMap<u64, u64>,
    inner: HashMap<u64, Response>,
    subscribed: HashSet<(String, String)>,
    interceptions: Vec<(String, Value)>,
    failed: bool,
}

impl Client {
    pub async fn inspect(&self, socket: WebSocket) {
        let (mut output, mut input) = socket.split();
        let (outgoing, mut answers) = mpsc::channel(256);
        let (commands, incoming) = mpsc::channel(64);
        let frontend = Frontend::new(self.dom.clone(), incoming, outgoing);
        if self.join.send(frontend).await.is_err() {
            return;
        }
        let reader = async {
            while let Some(Ok(frame)) = input.next().await {
                let Frame::Text(text) = frame else {
                    if matches!(frame, Frame::Close(_)) {
                        break;
                    }
                    continue;
                };
                let Some(outer) = Command::parse(&text) else {
                    break;
                };
                let inner = if outer.method == "Target.sendMessageToTarget" {
                    let Some(text) = outer.params["message"].as_str() else {
                        break;
                    };
                    let Some(inner) = Command::parse(text) else {
                        break;
                    };
                    Some(inner)
                } else {
                    None
                };
                if commands
                    .try_send(Request {
                        outer,
                        inner,
                        document: None,
                    })
                    .is_err()
                {
                    break;
                }
            }
        };
        let writer = async {
            while let Some(text) = answers.recv().await {
                if output.send(Frame::text(text)).await.is_err() {
                    break;
                }
            }
        };
        tokio::select! { () = reader => {}, () = writer => {} }
    }
}

fn dispatch(target: &str, message: &Value) -> Value {
    json!({"method":"Target.dispatchMessageFromTarget","params":{"targetId":target,"message":message.to_string()}})
}

impl Frontend {
    fn new(
        dom: Arc<Mutex<()>>,
        incoming: mpsc::Receiver<Request>,
        outgoing: mpsc::Sender<String>,
    ) -> Self {
        Self {
            incoming,
            waiting: None,
            dom,
            outgoing,
            outer: HashMap::new(),
            inner: HashMap::new(),
            subscribed: HashSet::new(),
            interceptions: Vec::new(),
            failed: false,
        }
    }

    pub(super) fn requested_document(&self, target: &str, id: u64) -> bool {
        self.inner
            .get(&id)
            .is_some_and(|reply| reply.target == target && reply.document.is_some())
    }

    fn send(&mut self, packet: &Value) {
        if self.outgoing.try_send(packet.to_string()).is_err() {
            self.failed = true;
        }
    }

    pub(super) async fn next(active: &mut Option<Self>) -> Option<Request> {
        let Some(ui) = active else {
            return std::future::pending().await;
        };
        if ui.failed {
            return None;
        }
        tokio::select! {
            biased;
            () = ui.outgoing.closed() => None,
            next = async {
                if ui.waiting.is_none() {
                    ui.waiting = Some(ui.incoming.recv().await?);
                }
                let request = ui.waiting.as_mut()?;
                // getDocument invalidates every node id, including those in use by MCP.
                if request.inner.as_ref().is_some_and(|inner| inner.method == "DOM.getDocument") {
                    request.document = Some(ui.dom.clone().lock_owned().await);
                }
                ui.waiting.take()
            } => next,
        }
    }
}

impl Connection {
    pub(super) async fn join(&mut self, mut ui: Frontend) -> anyhow::Result<()> {
        if self
            .ui
            .as_ref()
            .is_some_and(|old| old.failed || old.outgoing.is_closed())
        {
            self.detach().await?;
        }
        if self.ui.is_some() {
            let _ = ui.outgoing.try_send("busy".to_owned());
            return Ok(());
        }
        ui.send(&self.targets[&self.target]);
        for (target, packet) in &self.targets {
            if target != &self.target {
                ui.send(packet);
            }
        }
        self.ui = Some(ui);
        Ok(())
    }

    pub(super) fn share(&mut self, target: &str, method: &str) -> bool {
        let Some((domain, action)) = method.split_once('.') else {
            return false;
        };
        if !matches!(domain, "Runtime" | "Page" | "Network" | "Console") {
            return false;
        }
        let key = (target.to_owned(), domain.to_owned());
        match action {
            "enable" => !self.enabled.insert(key),
            "disable" => {
                self.ui
                    .as_ref()
                    .is_some_and(|ui| ui.subscribed.contains(&key))
                    || match domain {
                        "Console" => self.events.console.receiver_count() > 0,
                        "Network" => self.events.network.receiver_count() > 0,
                        _ => true,
                    }
                    || !self.enabled.remove(&key)
            }
            _ => false,
        }
    }

    pub(super) async fn forward(&mut self, request: Request) -> anyhow::Result<()> {
        let Request {
            outer,
            inner,
            document,
        } = request;
        let ui = self.ui.as_mut().unwrap();
        if ui.outer.len() >= LIMIT || ui.inner.len() >= LIMIT || ui.subscribed.len() >= LIMIT {
            ui.failed = true;
            return Ok(());
        }
        self.next += 1;
        let id = self.next;
        let mut params = outer.params;
        if let Some(inner) = inner {
            let Some(target) = params["targetId"]
                .as_str()
                .filter(|target| self.targets.contains_key(*target))
            else {
                ui.send(&json!({"id":outer.id,"error":{"code":-32000,"message":"WebKit target closed"}}));
                return Ok(());
            };
            let target = target.to_owned();
            let method = inner.method.as_str();
            if let Some(domain) = method.strip_suffix(".enable") {
                ui.subscribed.insert((target.clone(), domain.to_owned()));
            } else if let Some(domain) = method.strip_suffix(".disable") {
                ui.subscribed.remove(&(target.clone(), domain.to_owned()));
            }
            match method {
                "Network.addInterception" if ui.interceptions.len() >= LIMIT => {
                    ui.failed = true;
                    return Ok(());
                }
                "Network.addInterception" => ui
                    .interceptions
                    .push((target.clone(), inner.params.clone())),
                "Network.removeInterception" => ui
                    .interceptions
                    .retain(|(t, p)| *t != target || *p != inner.params),
                _ => {}
            }
            if self.share(&target, method) {
                let ui = self.ui.as_mut().unwrap();
                ui.send(&json!({"id":outer.id,"result":{}}));
                if method == "Runtime.enable" && target == self.target {
                    for context in self.state.borrow().contexts.values() {
                        ui.send(&dispatch(
                            &target,
                            &json!({"method":"Runtime.executionContextCreated","params":context.params}),
                        ));
                    }
                }
                ui.send(&dispatch(&target, &json!({"id":inner.id,"result":{}})));
                return Ok(());
            }
            if document.is_some() && self.target == target {
                self.state.send_modify(|tree| tree.has_document = false);
            }
            self.ui.as_mut().unwrap().inner.insert(
                id,
                Response {
                    target,
                    id: inner.id,
                    document,
                },
            );
            params["message"] = json!({"id":id,"method":method,"params":inner.params})
                .to_string()
                .into();
        }
        let ui = self.ui.as_mut().unwrap();
        let text = json!({"id":id,"method":outer.method,"params":params}).to_string();
        if text.len() >= crate::native::webkit::COMMAND_LIMIT {
            ui.inner.remove(&id);
            ui.send(&json!({"id":outer.id,"error":{"code":-32000,"message":"Inspector command exceeds 128 KiB"}}));
            return Ok(());
        }
        ui.outer.insert(id, outer.id);
        self.socket.send(Message::text(text)).await?;
        Ok(())
    }

    pub(super) fn relay(&mut self, packet: &mut Value, nested: Option<&mut Value>) {
        let Some(ui) = &mut self.ui else { return };
        if let Some(id) = packet["id"].as_u64() {
            let Some(original) = ui.outer.remove(&id) else {
                return;
            };
            packet["id"] = original.into();
            if packet.get("error").is_some() {
                ui.inner.remove(&id);
            }
        } else if let Some(message) = nested
            && let Some(id) = message["id"].as_u64()
        {
            let Some(reply) = ui.inner.remove(&id) else {
                return;
            };
            if packet["params"]["targetId"] != reply.target {
                return;
            }
            if reply.document.is_some()
                && self.target == reply.target
                && let Some(root) = message["result"].get("root")
            {
                self.state.send_modify(|tree| tree.document(root));
            }
            message["id"] = reply.id.into();
            packet["params"]["message"] = message.to_string().into();
        }
        ui.send(packet);
    }

    pub(super) fn forget(&mut self, target: &str) {
        self.targets.remove(target);
        self.provisional.take(target);
        self.enabled.retain(|(t, _)| t != target);
        if let Some(ui) = &mut self.ui {
            ui.inner.retain(|_, entry| entry.target != target);
            ui.subscribed.retain(|(t, _)| t != target);
            ui.interceptions.retain(|(t, _)| t != target);
        }
    }

    pub(super) async fn reset(
        &mut self,
        target: Option<&str>,
        method: &str,
        params: Value,
    ) -> anyhow::Result<()> {
        self.next += 1;
        let id = self.next;
        let mut packet = json!({"id":id,"method":method,"params":params});
        if let Some(target) = target {
            if self.share(target, method) {
                return Ok(());
            }
            packet = json!({"id":id,"method":"Target.sendMessageToTarget","params":{"targetId":target,"message":packet.to_string()}});
        }
        self.socket.send(Message::text(packet.to_string())).await?;
        Ok(())
    }

    pub(super) async fn detach(&mut self) -> anyhow::Result<()> {
        let Some(ui) = self.ui.take() else {
            return Ok(());
        };
        self.reset(
            None,
            "Target.setPauseOnStart",
            json!({"pauseOnStart":false}),
        )
        .await?;
        for target in self.targets.keys().cloned().collect::<Vec<_>>() {
            self.reset(None, "Target.resume", json!({"targetId":target}))
                .await?;
            for (method, params) in [
                ("Debugger.setBreakpointsActive", json!({"active":false})),
                ("Debugger.resume", json!({})),
                ("Network.setInterceptionEnabled", json!({"enabled":false})),
                (
                    "Network.setResourceCachingDisabled",
                    json!({"disabled":false}),
                ),
                ("Network.setExtraHTTPHeaders", json!({"headers":{}})),
                ("DOM.setInspectModeEnabled", json!({"enabled":false})),
                ("DOM.hideHighlight", json!({})),
                ("Page.setBootstrapScript", json!({})),
                ("Page.overrideUserAgent", json!({})),
                ("Page.setEmulatedMedia", json!({"media":""})),
                ("Page.setShowPaintRects", json!({"result":false})),
                ("Page.setShowRulers", json!({"result":false})),
                ("Console.setConsoleClearAPIEnabled", json!({"enable":true})),
            ] {
                self.reset(Some(&target), method, params).await?;
            }
        }
        for (target, params) in ui.interceptions {
            self.reset(Some(&target), "Network.removeInterception", params)
                .await?;
        }
        for (target, domain) in ui.subscribed {
            self.reset(Some(&target), &format!("{domain}.disable"), json!({}))
                .await?;
        }
        self.reset(None, "Browser.disable", json!({})).await?;
        self.reset(None, "Storage.disable", json!({})).await
    }
}
