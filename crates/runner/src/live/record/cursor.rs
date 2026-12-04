use std::{collections::HashMap, sync::Arc, time::Duration};

use aperture_compositor::{CursorFrame, CursorSprite, WindowId};
use tracing::warn;

use crate::live::edit::cursor::{Image, Point, Sample, Track};

/// Bounds the memory held for a page that animates its custom cursor.
const IMAGE_BUDGET: usize = 32 * 1024 * 1024;

/// The compositor's cursor changes and the window each part of the raw video shows.
#[derive(Default)]
pub(super) struct Capture {
    samples: Vec<(Duration, Option<(WindowId, Point)>)>,
    windows: Vec<(i64, WindowId)>,
    images: Vec<Image>,
    known: HashMap<Arc<CursorSprite>, usize>,
    previous: Option<(Arc<CursorSprite>, Option<usize>)>,
    bytes: usize,
    full: bool,
}

impl Capture {
    pub fn sample(&mut self, frame: CursorFrame, wanted: WindowId) {
        let showing = self.windows.last().map(|&(_, window)| window);
        let point = frame
            .pointer
            .filter(|point| point.window == wanted || Some(point.window) == showing)
            .and_then(|point| {
                let image = self.image(point.sprite)?;
                Some((
                    point.window,
                    Point {
                        x: point.x,
                        y: point.y,
                        image,
                    },
                ))
            });
        if self.samples.last().map(|&(_, previous)| previous) != Some(point) {
            let time = self
                .samples
                .last()
                .map_or(frame.time, |&(previous, _)| frame.time.max(previous));
            self.samples.push((time, point));
        }
    }

    fn image(&mut self, sprite: Arc<CursorSprite>) -> Option<usize> {
        if let Some((previous, id)) = &self.previous
            && Arc::ptr_eq(previous, &sprite)
        {
            return *id;
        }
        let id = if let Some(&known) = self.known.get(&sprite) {
            Some(known)
        } else if self.bytes + sprite.rgba.len() <= IMAGE_BUDGET {
            let id = self.images.len();
            self.bytes += sprite.rgba.len();
            self.images.push(Image::from(sprite.as_ref()));
            self.known.insert(sprite.clone(), id);
            Some(id)
        } else {
            if !self.full {
                warn!("cursor image budget exhausted for a recording");
                self.full = true;
            }
            None
        };
        self.previous = Some((sprite, id));
        id
    }

    pub fn window(&mut self, time: i64, window: WindowId) {
        if self
            .windows
            .last()
            .is_none_or(|&(_, previous)| previous != window)
        {
            self.windows.push((time, window));
        }
    }

    pub fn finish(self, first: Duration, duration: i64) -> Track {
        let mut track = Track {
            images: self.images,
            samples: Vec::new(),
        };
        let mut windows = self.windows.into_iter().peekable();
        let mut samples = self
            .samples
            .into_iter()
            .map(|(time, point)| (time.saturating_sub(first).as_millis() as i64, point))
            .peekable();
        let mut window = None;
        let mut pointer = None;

        loop {
            let at = windows
                .peek()
                .map(|(at, _)| *at)
                .into_iter()
                .chain(samples.peek().map(|(at, _)| *at))
                .min();
            let Some(at) = at.filter(|at| *at <= duration) else {
                break;
            };
            while let Some((_, id)) = windows.next_if(|(time, _)| *time == at) {
                window = Some(id);
            }
            while let Some((_, next)) = samples.next_if(|(time, _)| *time == at) {
                pointer = next;
            }
            let point = pointer
                .filter(|(over, _)| Some(*over) == window)
                .map(|(_, point)| point);
            if track.samples.last().map(|sample| sample.point) != Some(point) {
                track.samples.push(Sample { at_ms: at, point });
            }
        }
        track
    }
}
