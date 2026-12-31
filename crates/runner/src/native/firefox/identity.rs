use std::collections::{BTreeMap, BTreeSet};

use anyhow::{Context, ensure};
use aperture_compositor::{Handle, Viewport, WindowId};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use browse_bidi::BiDiTransport;
use futures_util::future::try_join_all;
use serde_json::json;
use uuid::Uuid;

type Size = (u32, u32);

async fn size(transport: &dyn BiDiTransport, context: &str) -> anyhow::Result<Size> {
    let screenshot = transport
        .send(
            "browsingContext.captureScreenshot",
            json!({
                "context": context, "origin": "viewport", "format": {"type": "image/png"}
            }),
        )
        .await?;
    let prefix = screenshot["data"]
        .as_str()
        .and_then(|s| s.get(..32))
        .context("missing screenshot header")?;
    let png = BASE64_STANDARD.decode(prefix)?;
    ensure!(
        png.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") && png.len() == 24,
        "invalid PNG header"
    );
    Ok((
        u32::from_be_bytes(png[16..20].try_into()?),
        u32::from_be_bytes(png[20..24].try_into()?),
    ))
}

struct Staged<'a> {
    compositor: &'a Handle,
    windows: &'a [WindowId],
    original: Viewport,
}

impl Drop for Staged<'_> {
    fn drop(&mut self) {
        for &window in self.windows {
            self.compositor.set_viewport(window, self.original);
        }
    }
}

async fn sized(compositor: &Handle, window: WindowId, size: Option<Size>) -> anyhow::Result<()> {
    let mut frames = compositor.frames(window).await?;
    frames
        .wait_for(|frame| {
            frame.as_ref().is_some_and(|frame| {
                frame.sized && size.is_none_or(|size| (frame.width, frame.height) == size)
            })
        })
        .await?;
    Ok(())
}

impl Staged<'_> {
    async fn challenge(
        &self,
        transport: &dyn BiDiTransport,
        contexts: &BTreeSet<String>,
        base: u32,
    ) -> anyhow::Result<BTreeMap<WindowId, String>> {
        let mut codes = BTreeMap::new();
        for &window in self.windows {
            let (width, height) = loop {
                let bytes = Uuid::new_v4().into_bytes();
                let size = (base + u32::from(bytes[0]), 480 + u32::from(bytes[1]));
                if !codes.contains_key(&size) {
                    break size;
                }
            };
            codes.insert((width, height), window);
            self.compositor.set_viewport(
                window,
                Viewport {
                    width,
                    height,
                    scale: 1.0,
                },
            );
        }
        try_join_all(
            codes
                .iter()
                .map(|(&size, &window)| sized(self.compositor, window, Some(size))),
        )
        .await?;
        let mut bindings = BTreeMap::new();
        for context in contexts {
            let dimensions = size(transport, context).await?;
            let window = codes
                .remove(&dimensions)
                .context("Firefox viewport did not match a staged window")?;
            bindings.insert(window, context.clone());
        }
        ensure!(codes.is_empty(), "incomplete Firefox window assignment");
        Ok(bindings)
    }
}

// getTree.clientWindow stays cached after windows.create({tabId}). Challenge only
// unpublished windows, independently of page scripts and of the content of their titles.
pub(super) async fn identify(
    transport: &dyn BiDiTransport,
    compositor: &Handle,
    original: Viewport,
    windows: &[WindowId],
    contexts: &BTreeSet<String>,
) -> anyhow::Result<BTreeMap<WindowId, String>> {
    ensure!(
        windows.len() == contexts.len() && windows.len() < 65536,
        "ambiguous Firefox window inventory"
    );
    let staged = Staged {
        compositor,
        windows,
        original,
    };
    let owners = staged.challenge(transport, contexts, 640).await?;
    let verified = staged.challenge(transport, contexts, 896).await?;
    ensure!(verified == owners, "Firefox window assignment changed");
    drop(staged);
    try_join_all(windows.iter().map(|&id| sized(compositor, id, None))).await?;
    Ok(owners)
}
