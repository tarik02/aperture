use std::time::Duration;

use anyhow::{Context, ensure};
use axum::{
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::{io::AsyncWriteExt, sync::watch, time::timeout};

use super::Live;
use crate::{browser::Toolbox, targets::Target};

const REQUEST_LIMIT: usize = 1024 * 1024;
const RESPONSE_LIMIT: usize = 32 * 1024 * 1024;
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);

pub(super) async fn socket(
    State(mut live): State<Live>,
    Path(id): Path<String>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let Some(toolbox) = live.toolbox.filter(|_| live.features.devtools) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if live.restore.held() {
        return StatusCode::CONFLICT.into_response();
    }
    upgrade
        .max_frame_size(REQUEST_LIMIT)
        .max_message_size(REQUEST_LIMIT)
        .on_upgrade(move |mut socket| async move {
            if !live.targets.borrow().iter().any(|target| target.id == id) {
                return close(&mut socket, 1008, "Tab not found").await;
            }
            let Ok(_slot) = toolbox.slots.try_acquire() else {
                return close(&mut socket, 1013, "Firefox Toolbox busy").await;
            };
            let mut stopping = toolbox.stopping.subscribe();
            let result = tokio::select! {
                biased;
                _ = stopping.wait_for(|&stop| stop) => return,
                _ = gone(&mut live.targets, &id) => None,
                result = relay(&toolbox, &id, &mut socket) => Some(result),
            };
            drop(stopping);
            match result {
                None => close(&mut socket, 1001, "Tab closed").await,
                Some(Ok(())) => (),
                Some(Err(error)) => {
                    tracing::debug!(%error, "Firefox Toolbox disconnected");
                    close(&mut socket, 1011, "Firefox Toolbox disconnected").await;
                }
            }
        })
}

// Splitting a window briefly unpublishes the tab. RDP stays pinned to its BiDi context.
async fn gone(targets: &mut watch::Receiver<Vec<Target>>, id: &str) {
    let same = |target: &Target| target.id == id;
    while targets
        .wait_for(|list| !list.iter().any(same))
        .await
        .is_ok()
    {
        let back = targets.wait_for(|list| list.iter().any(same));
        if !matches!(timeout(Duration::from_secs(8), back).await, Ok(Ok(_))) {
            break;
        }
    }
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let frame = CloseFrame {
        code,
        reason: reason.into(),
    };
    let _ = timeout(
        Duration::from_secs(1),
        socket.send(Message::Close(Some(frame))),
    )
    .await;
}

async fn relay(toolbox: &Toolbox, id: &str, socket: &mut WebSocket) -> anyhow::Result<()> {
    #[derive(Deserialize)]
    struct Request {
        to: String,
        r#type: String,
    }
    #[derive(Deserialize)]
    struct Reply {
        from: String,
    }

    let (mut stream, browser_id, greeting) = timeout(Duration::from_secs(5), async {
        let (mut stream, browser_id) = toolbox.connect(id).await?;
        let data = Toolbox::read_packet(&mut stream, REQUEST_LIMIT).await?;
        ensure!(
            data.starts_with(b"{") && serde_json::from_slice::<Reply>(&data)?.from == "root",
            "missing RDP greeting"
        );
        Ok::<_, anyhow::Error>((stream, browser_id, String::from_utf8(data)?))
    })
    .await??;
    let (mut reader, mut writer) = stream.split();
    let (mut send, mut receive) = socket.split();
    let upstream = async {
        while let Some(message) = receive.next().await {
            let text = match message? {
                Message::Text(text) => text,
                Message::Close(_) => break,
                Message::Ping(_) | Message::Pong(_) => continue,
                Message::Binary(_) => anyhow::bail!("expected text RDP packet"),
            };
            let packet: Request = serde_json::from_str(&text).context("invalid RDP request")?;
            ensure!(
                text.trim_start().starts_with('{')
                    && (1..=256).contains(&packet.to.len())
                    && (1..=128).contains(&packet.r#type.len()),
                "invalid RDP destination"
            );
            timeout(WRITE_TIMEOUT, async {
                writer
                    .write_all(format!("{}:", text.len()).as_bytes())
                    .await?;
                writer.write_all(text.as_bytes()).await
            })
            .await??;
        }
        Ok(())
    };
    let downstream = async {
        let identity = serde_json::json!({"browserId": browser_id}).to_string();
        for packet in [identity, greeting] {
            timeout(WRITE_TIMEOUT, send.send(Message::Text(packet.into()))).await??;
        }
        loop {
            let data = Toolbox::read_packet(&mut reader, RESPONSE_LIMIT).await?;
            ensure!(
                data.starts_with(b"{") && !serde_json::from_slice::<Reply>(&data)?.from.is_empty(),
                "invalid RDP response"
            );
            let packet = String::from_utf8(data)?;
            timeout(WRITE_TIMEOUT, send.send(Message::Text(packet.into()))).await??;
        }
    };
    tokio::select! {
        result = upstream => result,
        result = downstream => result,
    }
}
