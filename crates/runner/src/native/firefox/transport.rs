use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};

use anyhow::{Context, ensure};
use async_trait::async_trait;
use browse_bidi::{BiDiError, BiDiEvent, BiDiTransport};
use futures_util::{SinkExt, StreamExt, future::BoxFuture};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    sync::{broadcast, mpsc, oneshot},
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message, protocol::WebSocketConfig},
};

type Reply = Result<Value, BiDiError>;

struct Call {
    method: String,
    params: Value,
    reply: oneshot::Sender<Reply>,
}

pub(super) struct Transport {
    calls: mpsc::Sender<Call>,
    events: broadcast::WeakSender<BiDiEvent>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Incoming {
    Success {
        id: u64,
        result: Value,
    },
    Error {
        id: u64,
        error: String,
        message: String,
    },
    Event {
        method: String,
        params: Value,
    },
}

async fn open(path: &Path) -> anyhow::Result<WebSocketStream<UnixStream>> {
    let stream = UnixStream::connect(path).await?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(1 << 30))
        .max_frame_size(Some(1 << 30));
    let (ws, _) = tokio_tungstenite::client_async_with_config(
        "ws://127.0.0.1:9222/session",
        stream,
        Some(config),
    )
    .await?;
    Ok(ws)
}

pub(super) async fn connect(path: &Path) -> anyhow::Result<Arc<Transport>> {
    let ws = timeout(Duration::from_secs(45), async {
        loop {
            if let Ok(Ok(ws)) = timeout(Duration::from_secs(2), open(path)).await {
                return ws;
            }
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .context("Firefox did not open its WebDriver BiDi endpoint")?;
    let (calls, incoming) = mpsc::channel(256);
    let (events, _) = broadcast::channel(4096);
    let client = Arc::new(Transport {
        calls,
        events: events.downgrade(),
    });
    tokio::spawn(async move {
        if let Err(error) = serve(ws, incoming, events).await {
            tracing::debug!(%error, "Firefox BiDi connection ended");
        }
    });
    Ok(client)
}

async fn serve(
    mut ws: WebSocketStream<UnixStream>,
    mut calls: mpsc::Receiver<Call>,
    events: broadcast::Sender<BiDiEvent>,
) -> anyhow::Result<()> {
    let mut pending = HashMap::<u64, oneshot::Sender<Reply>>::new();
    let mut id = 0_u64;
    loop {
        tokio::select! {
            call = calls.recv() => {
                let Some(call) = call else { return Ok(()) };
                id += 1;
                if id.is_multiple_of(128) {
                    pending.retain(|_, reply| !reply.is_closed());
                }
                if pending.len() >= 4096 {
                    let _ = call.reply.send(Err(BiDiError::Overloaded));
                    continue;
                }
                let command = json!({"id": id, "method": call.method, "params": call.params});
                timeout(Duration::from_secs(2), ws.send(Message::text(command.to_string()))).await??;
                pending.insert(id, call.reply);
            }
            frame = ws.next() => {
                let Some(frame) = frame else { return Ok(()) };
                let Message::Text(text) = frame? else { continue };
                let (id, reply) = match serde_json::from_str::<Incoming>(&text)? {
                    Incoming::Event { method, params } => {
                        let _ = events.send(BiDiEvent { method, params });
                        continue;
                    }
                    Incoming::Success { id, result } => (id, Ok(result)),
                    Incoming::Error { id, error, message } => (id, Err(BiDiError::Command { error, message })),
                };
                if let Some(waiter) = pending.remove(&id) {
                    let _ = waiter.send(reply);
                }
            }
        }
    }
}

#[async_trait]
impl BiDiTransport for Transport {
    async fn send(&self, method: &str, params: Value) -> Reply {
        self.send_detached(method, params)?.await
    }

    fn send_detached(
        &self,
        method: &str,
        params: Value,
    ) -> Result<BoxFuture<'static, Reply>, BiDiError> {
        let (reply, answer) = oneshot::channel();
        self.calls
            .try_send(Call {
                method: method.into(),
                params,
                reply,
            })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => BiDiError::Overloaded,
                mpsc::error::TrySendError::Closed(_) => BiDiError::Closed,
            })?;
        Ok(Box::pin(async move {
            answer.await.unwrap_or(Err(BiDiError::Closed))
        }))
    }

    fn events(&self) -> broadcast::Receiver<BiDiEvent> {
        self.events
            .upgrade()
            .map_or_else(|| broadcast::channel(1).1, |tx| tx.subscribe())
    }
}

// BiDi browser.close removes the tabs before saving SessionStore. Quit Firefox as an app.
pub(super) async fn quit(path: &Path) -> anyhow::Result<()> {
    let mut stream = BufReader::new(UnixStream::connect(path).await?);
    ensure!(
        read(&mut stream).await?["marionetteProtocol"] == 3,
        "unsupported Marionette protocol"
    );
    for (id, method, params) in [
        (
            1,
            "WebDriver:NewSession",
            json!({"capabilities":{"alwaysMatch":{}}}),
        ),
        (2, "Marionette:Quit", json!({"flags":["eAttemptQuit"]})),
    ] {
        let message = json!([0, id, method, params]).to_string();
        stream
            .write_all(format!("{}:{message}", message.len()).as_bytes())
            .await?;
        let reply = read(&mut stream).await?;
        ensure!(
            reply[0] == 1 && reply[1] == id && reply[2].is_null(),
            "Firefox refused {method}"
        );
        if method == "Marionette:Quit" {
            ensure!(
                reply[3]["in_app"] == true && reply[3]["forced"] == false,
                "Firefox did not quit cleanly"
            );
        }
    }
    Ok(())
}

async fn read(stream: &mut BufReader<UnixStream>) -> anyhow::Result<Value> {
    let mut size = 0;
    for _ in 0..10 {
        let byte = stream.read_u8().await?;
        if byte == b':' {
            let mut data = vec![0; size];
            stream.read_exact(&mut data).await?;
            return Ok(serde_json::from_slice(&data)?);
        }
        ensure!(byte.is_ascii_digit(), "invalid Marionette frame");
        size = size * 10 + usize::from(byte - b'0');
        ensure!(size <= 1024 * 1024, "oversize Marionette frame");
    }
    anyhow::bail!("invalid Marionette frame")
}
