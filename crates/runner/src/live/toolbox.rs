use std::time::Duration;

use anyhow::{Context, bail, ensure};
use aperture_compositor::{Config, Cursor, Handle, Viewport, WindowId};
use aperture_runner::Area;
use axum::{
    extract::{
        State, WebSocketUpgrade,
        ws::{Message as Frame, WebSocket},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use buffa::Message as _;
use futures_util::{SinkExt, StreamExt};
use tokio::{sync::watch, time::timeout};

use super::{Live, client, http::vouched, tiles};
use crate::{
    browser::Toolbox,
    proto::aperture::live::v1::{self as pb, client_message::Message, server_message},
};

pub(super) async fn socket(
    State(live): State<Live>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    match vouched(&headers) {
        Ok(Some(who)) if who.tab.is_none() && who.access.writes(Area::Cdp) => (),
        Ok(None) => (),
        _ => return StatusCode::FORBIDDEN.into_response(),
    }
    let Some(toolbox) = live.toolbox.filter(|_| live.features.devtools) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if live.restore.held() {
        return StatusCode::CONFLICT.into_response();
    }
    upgrade
        .max_message_size(64 * 1024)
        .on_upgrade(move |mut socket| async move {
            if let Err(error) = serve(&toolbox, &mut socket, live.targets).await {
                tracing::debug!(%error, "Firefox Toolbox disconnected");
            }
        })
}

fn decode(frame: Frame) -> anyhow::Result<Option<Message>> {
    match frame {
        Frame::Binary(data) => Ok(pb::ClientMessage::decode_from_slice(&data)?.message),
        Frame::Ping(_) | Frame::Pong(_) => Ok(None),
        _ => bail!("expected a binary Toolbox message"),
    }
}

async fn serve(
    toolbox: &Toolbox,
    socket: &mut WebSocket,
    mut targets: watch::Receiver<Vec<crate::targets::Target>>,
) -> anyhow::Result<()> {
    let first = timeout(Duration::from_secs(10), socket.recv())
        .await?
        .context("no greeting")??;
    let Some(Message::Hello(hello)) = decode(first)? else {
        bail!("missing Toolbox greeting")
    };
    let tab = hello.tab.context("missing Toolbox tab")?;
    let target = targets
        .borrow()
        .iter()
        .find(|t| t.tab == tab)
        .context("tab not found")?
        .clone();
    let _slot = toolbox.slots.try_acquire()?;
    let display = toolbox.display();
    let compositor = aperture_compositor::start(Config {
        socket: display.clone(),
        viewport: Viewport {
            width: 860,
            height: 380,
            scale: 1.0,
        },
        cursor_theme: None,
        gpu: false,
        frame_layouts: Vec::new(),
    })?;
    let (to_client, mut from_client) = socket.split();
    let (size, sizes) = watch::channel(None);
    let (ready, window) = watch::channel(None);
    let viewer = async {
        let mut child =
            timeout(Duration::from_secs(5), toolbox.open(&display, &target.id)).await??;
        let mut windows = compositor.windows();
        let present = async {
            let mut shown = None;
            loop {
                let root = {
                    let all = windows.borrow_and_update();
                    let mut roots = all.iter().filter(|w| w.parent.is_none());
                    let root = roots.next().map(|w| w.id);
                    ensure!(roots.next().is_none(), "ambiguous viewer window");
                    root
                };
                if shown.is_some() {
                    ensure!(shown == root, "viewer closed");
                } else if let Some(id) = root {
                    compositor.focus(id);
                    shown = root;
                    ready.send_replace(root);
                }
                windows.changed().await?;
            }
        };
        tokio::select! {
            exit = child.wait() => bail!("viewer exited: {}",exit?),
            end = present => end,
        }
    };
    let input = async {
        while let Some(frame) = from_client.next().await {
            if let Some(message) = decode(frame?)? {
                if let Message::Viewport(v) = message {
                    size.send_replace(Some(
                        Viewport {
                            width: v.width,
                            height: v.height,
                            scale: 1.0,
                        }
                        .bounded(),
                    ));
                } else if let Some(id) = *window.borrow()
                    && let Some(input) = client::direct_input(id, 1.0, message)
                {
                    compositor.input(input);
                }
            }
        }
        Ok(())
    };
    tokio::select! {
        biased;
        _ = targets.wait_for(|list| !list.iter().any(|t| t.id == target.id && t.tab == tab && t.window == target.window)) => Ok(()),
        result = input => result,
        result = viewer => result,
        result = picture(&compositor, tab, window.clone(), sizes, to_client) => result,
    }
}

async fn picture(
    compositor: &Handle,
    tab: u32,
    mut window: watch::Receiver<Option<WindowId>>,
    mut sizes: watch::Receiver<Option<Viewport>>,
    mut socket: futures_util::stream::SplitSink<&mut WebSocket, Frame>,
) -> anyhow::Result<()> {
    let window = timeout(Duration::from_secs(60), window.wait_for(Option::is_some))
        .await??
        .context("missing viewer window")?;
    let (watch, mut tiles) = tiles::start(compositor.clone());
    watch.send_replace(Some((tab, window)));
    let mut cursor = compositor.cursor();
    loop {
        let message = tokio::select! {
            changed = sizes.changed() => {
                changed?;
                if let Some(viewport) = *sizes.borrow_and_update() {
                    compositor.set_viewport(window, viewport);
                }
                continue;
            }
            changed = cursor.changed() => {
                changed?;
                let cursor = match &*cursor.borrow_and_update() {
                    Cursor::Hidden => pb::cursor::Cursor::Hidden(Box::default()),
                    Cursor::Named(name) => pb::cursor::Cursor::Named((*name).to_owned()),
                };
                server_message::Message::Cursor(Box::new(pb::Cursor {cursor:Some(cursor),..Default::default()}))
            }
            tile = tiles.recv() => server_message::Message::Tile(Box::new(tile.context("viewer ended")?)),
        };
        let reply = pb::ServerMessage {
            message: Some(message),
            ..Default::default()
        };
        socket
            .send(Frame::Binary(reply.encode_to_vec().into()))
            .await?;
    }
}
