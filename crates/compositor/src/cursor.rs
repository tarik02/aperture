//! Cursor images sampled separately from the window video.

use std::{collections::HashMap, fs, path::PathBuf, sync::Arc};

use smithay::{
    input::pointer::{CursorImageStatus, CursorImageSurfaceData},
    utils::Logical,
    wayland::compositor::with_states,
};

use crate::{CursorShape, CursorSprite, render::Renderer};

const SIZE: u32 = 32;
pub(crate) const MAX_SPRITE: u32 = 512;

pub struct Theme {
    dir: Option<PathBuf>,
    loaded: HashMap<(&'static str, u32), Option<Arc<CursorSprite>>>,
}

impl Theme {
    pub fn new(dir: Option<PathBuf>) -> Self {
        Self {
            dir,
            loaded: HashMap::new(),
        }
    }

    pub fn image(
        &mut self,
        renderer: &mut Renderer,
        status: &CursorImageStatus,
        scale: f64,
    ) -> anyhow::Result<Option<Arc<CursorSprite>>> {
        match status {
            CursorImageStatus::Hidden => Ok(None),
            CursorImageStatus::Named(icon) => {
                let name = icon.name();
                let size = (f64::from(SIZE) * scale).round() as u32;
                Ok(self
                    .loaded
                    .entry((name, size))
                    .or_insert_with(|| theme_image(self.dir.as_deref(), name, size))
                    .clone())
            }
            CursorImageStatus::Surface(surface) => {
                let hotspot = with_states(surface, |states| {
                    states
                        .data_map
                        .get::<CursorImageSurfaceData>()
                        .and_then(|data| data.lock().ok().map(|attributes| attributes.hotspot))
                })
                .unwrap_or_default();
                Ok(renderer
                    .cursor_surface(surface, hotspot, scale)?
                    .map(Arc::new))
            }
        }
    }
}

fn theme_image(
    dir: Option<&std::path::Path>,
    name: &'static str,
    size: u32,
) -> Option<Arc<CursorSprite>> {
    let dir = dir?;
    let image = [name, "default"].into_iter().find_map(|name| {
        let bytes = fs::read(dir.join("cursors").join(name)).ok()?;
        xcursor::parser::parse_xcursor(&bytes)?
            .into_iter()
            .filter(|image| {
                image.width > 0
                    && image.height > 0
                    && image.width <= MAX_SPRITE
                    && image.height <= MAX_SPRITE
            })
            .min_by_key(|image| image.size.abs_diff(size))
    })?;
    let hotspot =
        smithay::utils::Point::<i32, Logical>::from((image.xhot as i32, image.yhot as i32));
    Some(Arc::new(CursorSprite {
        shape: CursorShape::Named(name),
        width: image.width,
        height: image.height,
        hotspot: (hotspot.x, hotspot.y),
        rgba: image.pixels_rgba,
    }))
}
