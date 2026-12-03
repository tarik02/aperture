//! The cursor's track in the raw video and its placement in an edit.

use std::{fmt::Write as _, path::Path};

use anyhow::{Context, ensure};
use aperture_compositor::{CursorShape, CursorSprite};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::plan::{Piece, Segment, Video};

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Track {
    pub images: Vec<Image>,
    pub samples: Vec<Sample>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Shape {
    Named { name: String },
    Surface,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Image {
    shape: Shape,
    width: u32,
    height: u32,
    hotspot: (i32, i32),
    rgba: String,
}

impl From<&CursorSprite> for Image {
    fn from(sprite: &CursorSprite) -> Self {
        Self {
            shape: match sprite.shape {
                CursorShape::Named(name) => Shape::Named { name: name.into() },
                CursorShape::Surface => Shape::Surface,
            },
            width: sprite.width,
            height: sprite.height,
            hotspot: sprite.hotspot,
            rgba: STANDARD.encode(&sprite.rgba),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
    pub image: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Sample {
    pub at_ms: i64,
    pub point: Option<Point>,
}

#[derive(Serialize)]
pub struct Placed {
    raw_at_ms: i64,
    edited_at_ms: i64,
    point: Option<Point>,
}

impl Track {
    /// The cursor changes inside the kept pieces, and its state at the start of each.
    /// Places the cursor in the common canvas so that it zooms with the page.
    pub(super) fn place(
        &self,
        pieces: &[Piece],
        video: Video,
        segments: &[Segment],
    ) -> Vec<Placed> {
        let mut placed: Vec<Placed> = Vec::new();
        let mut edited = 0.0;
        for piece in pieces {
            if piece.start >= piece.end {
                continue;
            }
            let from = self
                .samples
                .partition_point(|sample| sample.at_ms <= piece.start);
            let to = self
                .samples
                .partition_point(|sample| sample.at_ms < piece.end);
            let first = segments.partition_point(|segment| segment.at_ms <= piece.start);
            let end = segments.partition_point(|segment| segment.at_ms < piece.end);
            let mut times = vec![piece.start];
            times.extend(self.samples[from..to].iter().map(|sample| sample.at_ms));
            times.extend(segments[first..end].iter().map(|segment| segment.at_ms));
            times.sort_unstable();
            times.dedup();
            for at in times {
                let index = self.samples.partition_point(|sample| sample.at_ms <= at);
                let segment = segments.partition_point(|segment| segment.at_ms <= at);
                let point = index
                    .checked_sub(1)
                    .and_then(|index| self.samples[index].point)
                    .zip(segment.checked_sub(1))
                    .map(|(mut point, index)| {
                        let (x, y) = segments[index].placed(video);
                        point.x = point.x.saturating_add(x as i32);
                        point.y = point.y.saturating_add(y as i32);
                        point
                    });
                let edited_at_ms =
                    (edited + (at - piece.start) as f64 / piece.speed).round() as i64;
                if placed
                    .last()
                    .is_some_and(|last| last.edited_at_ms == edited_at_ms)
                {
                    placed.pop();
                }
                if placed.last().map(|last| last.point) != Some(point) {
                    placed.push(Placed {
                        raw_at_ms: at,
                        edited_at_ms,
                        point,
                    });
                }
            }
            edited += (piece.end - piece.start) as f64 / piece.speed;
        }
        placed
    }

    pub(super) fn timeline(&self, placed: &[Placed]) -> Value {
        let images: Vec<_> = self
            .images
            .iter()
            .map(|image| {
                json!({
                    "shape": image.shape,
                    "width": image.width,
                    "height": image.height,
                    "hotspot": image.hotspot,
                })
            })
            .collect();
        json!({ "images": images, "samples": placed })
    }

    /// The overlay uses a sparse stream of small images and evaluates coordinates on
    /// the edited clock. A cursor can keep moving while the recorded page holds a frame.
    pub(super) async fn write_overlay(
        &self,
        work: &Path,
        placed: &[Placed],
    ) -> anyhow::Result<Option<String>> {
        let mut changes = Vec::<(i64, usize)>::new();
        let mut positions = Vec::new();
        let mut used = vec![false; self.images.len()];
        for sample in placed {
            let at = sample.edited_at_ms;
            let (x, y) = if let Some(point) = sample.point {
                let image = self
                    .images
                    .get(point.image)
                    .context("unknown cursor image")?;
                used[point.image] = true;
                if changes
                    .last()
                    .is_none_or(|&(_, before)| before != point.image)
                {
                    changes.push((if changes.is_empty() { 0 } else { at }, point.image));
                }
                (
                    i64::from(point.x) - i64::from(image.hotspot.0),
                    i64::from(point.y) - i64::from(image.hotspot.1),
                )
            } else {
                (-1_000_000_000, -1_000_000_000)
            };
            positions.push((at, (x, y)));
        }
        if changes.is_empty() {
            return Ok(None);
        }

        let images = self
            .images
            .iter()
            .zip(used)
            .enumerate()
            .filter_map(|(id, (image, used))| used.then_some((id, image)));
        let width = images
            .clone()
            .map(|(_, image)| image.width)
            .max()
            .unwrap_or_default();
        let height = images
            .clone()
            .map(|(_, image)| image.height)
            .max()
            .unwrap_or_default();
        ensure!(
            (1..=512).contains(&width) && (1..=512).contains(&height),
            "invalid cursor image size"
        );
        for (id, image) in images {
            let png = image.png(width, height)?;
            tokio::fs::write(work.join(format!("cursor-{id}.png")), png).await?;
        }
        let mut concat = "ffconcat version 1.0\n".to_owned();
        for (i, &(at, image)) in changes.iter().enumerate() {
            writeln!(concat, "file cursor-{image}.png\noption framerate 1000")?;
            if let Some(&(next, _)) = changes.get(i + 1) {
                writeln!(concat, "duration {:.3}", (next - at) as f64 / 1000.0)?;
            }
        }
        tokio::fs::write(work.join("cursor.concat"), concat).await?;
        let mut filter = "overlay=x='".to_owned();
        coordinate(&mut filter, &positions, |(x, _)| x)?;
        filter += "':y='";
        coordinate(&mut filter, &positions, |(_, y)| y)?;
        filter += "'";
        Ok(Some(filter))
    }
}

/// A balanced expression chooses the coordinate at a frame's timestamp. The overlay
/// can buffer frames while reading its image stream, so upstream position commands
/// would affect whichever frame it processes next.
fn coordinate(
    expression: &mut String,
    positions: &[(i64, (i64, i64))],
    axis: fn((i64, i64)) -> i64,
) -> std::fmt::Result {
    if let [(_, value)] = positions {
        return write!(expression, "{}", axis(*value));
    }
    let (left, right) = positions.split_at(positions.len() / 2);
    write!(expression, "if(lt(t,{:.3}),", right[0].0 as f64 / 1000.0)?;
    coordinate(expression, left, axis)?;
    expression.push(',');
    coordinate(expression, right, axis)?;
    expression.push(')');
    Ok(())
}

impl Image {
    fn png(&self, width: u32, height: u32) -> anyhow::Result<Vec<u8>> {
        ensure!(self.width > 0 && self.height > 0, "empty cursor image");
        let rgba = STANDARD
            .decode(&self.rgba)
            .context("invalid cursor image")?;
        ensure!(
            rgba.len() == (self.width * self.height * 4) as usize,
            "invalid cursor pixels"
        );
        let mut frame = vec![0; (width * height * 4) as usize];
        for (row, source) in frame
            .chunks_exact_mut(width as usize * 4)
            .zip(rgba.chunks_exact(self.width as usize * 4))
        {
            for (dest, pixel) in row
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(source.as_chunks::<4>().0)
            {
                let alpha = u32::from(pixel[3]);
                for channel in 0..3 {
                    dest[channel] = (u32::from(pixel[channel]) * 255 + alpha / 2)
                        .checked_div(alpha)
                        .unwrap_or_default()
                        .min(255) as u8;
                }
                dest[3] = pixel[3];
            }
        }
        let mut data = Vec::new();
        let mut encoder = png::Encoder::new(&mut data, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.write_header()?.write_image_data(&frame)?;
        Ok(data)
    }
}
