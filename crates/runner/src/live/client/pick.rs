//! A client that picks elements of the page it watches.

use std::time::Duration;

use anyhow::ensure;
use aperture_compositor::Frame;
use aperture_runner::Area;
use tracing::warn;

use super::{Client, NOT_ALLOWED};
use crate::{
    live::http::encode_png,
    pages::{Pick, Picked, PickedElement, Picking},
    proto::aperture::live::v1::{self as pb, picked, server_message},
};

/// How long what a page drew takes to be what its window shows.
const DRAWN_WITHIN: Duration = Duration::from_millis(60);

impl Client {
    pub(super) async fn pick(&mut self, asked: pb::Pick) -> anyhow::Result<()> {
        match asked.ask {
            Some(pb::pick::Ask::On(true)) => {
                ensure!(self.grant(Area::Input).write, NOT_ALLOWED);
                self.restored()?;
                let target = self.held()?;
                self.live.pages.pick(&target, Picking::Start).await?;
                self.picking = Some(target);
            }
            Some(pb::pick::Ask::On(false)) => self.leave_picking(),
            Some(pb::pick::Ask::Remove(id)) => {
                if let Some(target) = &self.picking {
                    self.live.pages.pick(target, Picking::Remove(&id)).await?;
                }
            }
            None => {}
        }
        Ok(())
    }

    /// Leaves the page the client picks elements of as it was. It is not waited for: a
    /// client that is gone does so as well.
    pub(super) fn leave_picking(&mut self) {
        let Some(target) = self.picking.take() else {
            return;
        };
        let pages = self.live.pages.clone();
        tokio::spawn(async move {
            // A page that is gone has nothing marked.
            pages.pick(&target, Picking::Stop).await.ok();
        });
    }

    /// Ends the picking once the client watches another tab, or someone else has the tab:
    /// their presses are for the page.
    pub(super) async fn keep_picking(&mut self) -> Result<(), axum::Error> {
        let Some(target) = &self.picking else {
            return Ok(());
        };
        let tab = self.tab();
        let taken = {
            let present = self.present.borrow();
            let mut leases = present.leases.iter();
            leases.any(|lease| Some(lease.tab) == tab && lease.holder != self.member.id)
        };
        if self.watches(target) && !taken {
            return Ok(());
        }
        self.end_picking().await
    }

    async fn end_picking(&mut self) -> Result<(), axum::Error> {
        self.leave_picking();
        self.send_picked(picked::What::Ended(true)).await
    }

    pub(super) async fn take_picked(&mut self, picked: Picked) -> Result<(), axum::Error> {
        if self.picking.as_ref() != Some(&picked.target) {
            return Ok(());
        }
        match picked.what {
            Pick::Element(element) => {
                self.picture_picked(picked.target, element);
                Ok(())
            }
            Pick::Removed(id) => self.send_picked(picked::What::Removed(id)).await,
            Pick::Ended => self.end_picking().await,
        }
    }

    /// Pictures a picked element, has the page mark it, and then tells the client of it.
    fn picture_picked(&self, target: String, element: PickedElement) {
        let Some((_, window)) = self.selected else {
            return;
        };
        let zoom = {
            let targets = self.live.targets.borrow();
            let found = targets.iter().find(|one| one.id == target);
            found.map_or(1.0, |target| target.zoom)
        };
        // A frame does not know where in the page it is: the press is known in both.
        let (left, top) = match element.frame {
            Some(_) => (
                self.pressed.0 - element.pressed_x,
                self.pressed.1 - element.pressed_y,
            ),
            None => (0.0, 0.0),
        };
        let mut told = pb::PickedElement {
            id: element.id,
            selector: element.selector,
            tag: element.tag,
            name: element.name,
            text: element.text,
            html: element.html,
            frame: element.frame,
            x: element.x + left,
            y: element.y + top,
            width: element.width,
            height: element.height,
            ..Default::default()
        };
        let live = self.live.clone();
        let pictured = self.pictured.0.clone();
        tokio::spawn(async move {
            tokio::time::sleep(DRAWN_WITHIN).await;
            let frame = live.compositor.screenshot(window).await;
            if let Err(err) = live.pages.pick(&target, Picking::Show).await {
                warn!(page = target, "what is picked is not marked: {err:#}");
            }
            let place = [told.x, told.y, told.width, told.height].map(|side| side * zoom);
            let picture = match frame {
                Ok(frame) => tokio::task::spawn_blocking(move || cut(&frame, place)).await,
                Err(err) => {
                    warn!(page = target, %err, "a picked element is not pictured");
                    Ok(None)
                }
            };
            told.picture = picture.ok().flatten().unwrap_or_default();
            // A client that is gone hears of nothing.
            pictured.send(told).await.ok();
        });
    }

    pub(super) async fn send_element(
        &mut self,
        element: pb::PickedElement,
    ) -> Result<(), axum::Error> {
        if self.picking.is_none() {
            return Ok(());
        }
        self.send_picked(picked::What::Element(Box::new(element)))
            .await
    }

    async fn send_picked(&mut self, what: picked::What) -> Result<(), axum::Error> {
        let picked = pb::Picked {
            what: Some(what),
            ..Default::default()
        };
        self.send(server_message::Message::Picked(Box::new(picked)))
            .await
    }
}

/// The part of a frame at `[x, y, width, height]`, in the window's logical pixels, as a PNG
/// picture; none where nothing of it is in the frame.
fn cut(frame: &Frame, [x, y, width, height]: [f64; 4]) -> Option<Vec<u8>> {
    let within = |at: f64, most: u32| (at * frame.scale).clamp(0.0, f64::from(most));
    let left = within(x, frame.width).floor() as usize;
    let top = within(y, frame.height).floor() as usize;
    let right = within(x + width, frame.width).ceil() as usize;
    let bottom = within(y + height, frame.height).ceil() as usize;
    if right <= left || bottom <= top {
        return None;
    }
    let row = frame.width as usize * 4;
    let rgba = (top..bottom)
        .flat_map(|line| &frame.rgba[line * row + left * 4..line * row + right * 4])
        .copied()
        .collect();
    let png = encode_png((right - left) as u32, (bottom - top) as u32, rgba);
    png.inspect_err(|err| warn!(%err, "a picked element's picture is not encoded"))
        .ok()
}
