use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};

use anyhow::Context;
use aperture_compositor::{Button, Input};
use async_trait::async_trait;
use browse_cdp::{Cdp, CdpError, CdpEvent, CdpTabDriver};
use browse_core::{DriverError, DriverResult, TabDriver};
use serde_json::{Value, json};
use tokio::{sync::broadcast, time::timeout};

use super::{DRAWN_WITHIN, TabSession, evdev_code};
use crate::cdp;

pub(super) struct Connection {
    browser: cdp::Client,
    session: String,
    events: Mutex<Option<broadcast::Sender<CdpEvent>>>,
}

impl Connection {
    pub async fn attach(browser: cdp::Client, target: &str) -> anyhow::Result<Arc<Self>> {
        // Before attaching, so no event of the session is missed.
        let mut browser_events = browser.events();
        let attached = browser
            .call(
                "Target.attachToTarget",
                json!({ "targetId": target, "flatten": true }),
            )
            .await?;
        let session = attached["sessionId"]
            .as_str()
            .context("the browser attached no session")?
            .to_owned();
        let (events, _) = broadcast::channel(1024);
        let attached = Arc::new(Self {
            browser,
            session,
            events: Mutex::new(Some(events.clone())),
        });

        // Events of the tab's session are the tab's own; those of the sessions attached
        // below it, such as out-of-process frames, are passed on under their session id.
        let tab = Arc::downgrade(&attached);
        let own = attached.session.clone();
        tokio::spawn(async move {
            let mut children: HashSet<String> = HashSet::new();
            while let Some(event) = browser_events.next().await {
                let about = event.params["sessionId"].as_str();
                let session_id = match &event.session {
                    Some(session) if *session == own => None,
                    Some(session) if children.contains(session) => Some(session.clone()),
                    // The browser says the tab's session ended.
                    None if event.method == "Target.detachedFromTarget" && about == Some(&own) => {
                        break;
                    }
                    _ => continue,
                };
                match (event.method.as_str(), about) {
                    ("Target.attachedToTarget", Some(child)) => {
                        children.insert(child.to_owned());
                    }
                    ("Target.detachedFromTarget", Some(child)) => {
                        children.remove(child);
                    }
                    _ => {}
                }
                let _ = events.send(CdpEvent {
                    method: event.method,
                    params: event.params,
                    session_id,
                });
            }
            if let Some(tab) = tab.upgrade() {
                tab.events.lock().expect("not poisoned").take();
            }
        });
        Ok(attached)
    }

    pub fn is_attached(&self) -> bool {
        self.events.lock().expect("not poisoned").is_some()
    }

    pub fn driver(self: &Arc<Self>, tab: Arc<TabSession>) -> Arc<dyn TabDriver> {
        CdpTabDriver::new(Arc::new(Commands {
            connection: self.clone(),
            tab,
        }))
    }

    pub async fn evaluate(&self, expression: &str) -> Option<Value> {
        let answer = self
            .browser
            .call_in(
                Some(&self.session),
                "Runtime.evaluate",
                json!({
                    "expression": expression,
                    "returnByValue": true,
                    "awaitPromise": true,
                }),
            )
            .await
            .ok()?;
        answer.pointer("/result/value").cloned()
    }

    pub async fn insert(&self, text: &str) -> DriverResult<()> {
        self.browser
            .call_in(
                Some(&self.session),
                "Input.insertText",
                json!({ "text": text }),
            )
            .await
            .map_err(|err| DriverError::Protocol(err.to_string()))?;
        Ok(())
    }
}

struct Commands {
    connection: Arc<Connection>,
    tab: Arc<TabSession>,
}

impl Commands {
    // `browse` captures the visual viewport. Include the scrollbar gutters and use
    // the page's pixel ratio, not that of the window it is drawn into.
    fn viewport(&self, metrics: &mut Value) {
        let targets = self.tab.targets.borrow();
        let Some(target) = targets.iter().find(|target| target.id == self.tab.target) else {
            return;
        };
        let css = &metrics["cssVisualViewport"];
        if !target.own || target.mobile || css["scale"] != 1.0 || css["zoom"] != 1.0 {
            return;
        }
        for (key, side) in [
            ("clientWidth", target.width),
            ("clientHeight", target.height),
        ] {
            metrics["cssVisualViewport"][key] = json!(side);
            metrics["visualViewport"][key] = json!(f64::from(side) * target.scale);
        }
    }

    fn input(&self, method: &str, params: &Value) -> Option<Input> {
        let window = self.tab.window()?;
        let zoom = self.tab.zoom();
        Some(match (method, params["type"].as_str()?) {
            ("Input.dispatchMouseEvent", "mouseMoved") => Input::PointerMotion {
                window,
                x: params["x"].as_f64()? * zoom,
                y: params["y"].as_f64()? * zoom,
            },
            ("Input.dispatchMouseEvent", kind @ ("mousePressed" | "mouseReleased")) => {
                Input::PointerButton {
                    window,
                    x: params["x"].as_f64()? * zoom,
                    y: params["y"].as_f64()? * zoom,
                    button: match params["button"].as_str()? {
                        "left" => Button::Left,
                        "right" => Button::Right,
                        "middle" => Button::Middle,
                        "back" => Button::Back,
                        "forward" => Button::Forward,
                        _ => return None,
                    },
                    pressed: kind == "mousePressed",
                }
            }
            ("Input.dispatchKeyEvent", kind @ ("keyDown" | "rawKeyDown" | "keyUp")) => Input::Key {
                window,
                code: evdev_code(params["code"].as_str()?)?,
                pressed: kind != "keyUp",
            },
            _ => return None,
        })
    }
}

impl From<cdp::Error> for CdpError {
    fn from(err: cdp::Error) -> Self {
        match err {
            cdp::Error::Refused(message) => Self::from_raw(message),
            cdp::Error::Detached => Self::Detached(err.to_string()),
            cdp::Error::Gone => Self::Disconnected,
        }
    }
}

#[async_trait]
impl Cdp for Commands {
    async fn send(
        &self,
        method: &str,
        params: Value,
        session_id: Option<&str>,
    ) -> Result<Value, CdpError> {
        let refused = |error: DriverError| CdpError::Protocol(error.to_string());
        let _turn = if method.starts_with("Input.") && session_id.is_none() {
            let (actor, tab, turn) = self.tab.begin().await.map_err(refused)?;
            if let Some(input) = self.input(method, &params) {
                let count = params["clickCount"].as_u64().unwrap_or(1);
                self.tab
                    .deliver(actor, tab, input, count)
                    .await
                    .map_err(refused)?;
                return Ok(json!({}));
            }
            if method == "Input.insertText"
                && let Some(text) = params["text"].as_str()
            {
                self.tab
                    .insert_text(actor, tab, text)
                    .await
                    .map_err(refused)?;
                return Ok(json!({}));
            }
            Some(turn)
        } else {
            None
        };
        // Input the page gets as it is goes into the journals too: a key press or a typed
        // character changes too few pixels for the edit to see, and the call it is part of
        // counts only where it starts. What was typed is left out of the journal.
        let kind = match (method, params["type"].as_str()) {
            ("Input.dispatchMouseEvent", Some("mouseWheel")) => Some("wheel"),
            ("Input.dispatchMouseEvent", _) => None,
            ("Input.dispatchKeyEvent", Some("keyDown" | "rawKeyDown"))
            | ("Input.insertText", _) => Some("key"),
            ("Input.dispatchKeyEvent", _) => None,
            _ if method.starts_with("Input.dispatch") || method.starts_with("Input.ime") => {
                Some("input")
            }
            _ => None,
        };
        if let Some(kind) = kind {
            let fields = if kind == "wheel" {
                json!({
                    "x": params["x"],
                    "y": params["y"],
                    "dx": params["deltaX"],
                    "dy": params["deltaY"],
                })
            } else {
                json!({})
            };
            let now = self.tab.recordings.now();
            self.tab
                .recordings
                .note(Some(&self.tab.target), kind, now, fields);
        }
        let call = self.connection.browser.call_in(
            Some(session_id.unwrap_or(&self.connection.session)),
            method,
            params,
        );
        if method != "Page.captureScreenshot" {
            let mut answer = call.await?;
            if method == "Page.getLayoutMetrics" && session_id.is_none() {
                self.viewport(&mut answer);
            }
            return Ok(answer);
        }
        match timeout(DRAWN_WITHIN, call).await {
            Ok(answer) => answer.map_err(CdpError::from),
            Err(_) => {
                let tab = self
                    .tab
                    .tab()
                    .map_or_else(|| self.tab.target.clone(), |tab| tab.to_string());
                Err(CdpError::Protocol(format!(
                    "tab {tab} drew nothing for {} s: its window may show another page",
                    DRAWN_WITHIN.as_secs()
                )))
            }
        }
    }

    fn events(&self) -> broadcast::Receiver<CdpEvent> {
        match &*self.connection.events.lock().expect("not poisoned") {
            Some(events) => events.subscribe(),
            // Closed from the start.
            None => broadcast::channel(1).1,
        }
    }
}
