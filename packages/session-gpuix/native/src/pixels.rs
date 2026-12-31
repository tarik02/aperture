//! Decoded frames as pixels.

use libwebrtc::video_frame::BoxVideoFrame;
use yuv::{YuvPlanarImage, YuvRange, YuvStandardMatrix, yuv420_to_bgra};

/// The highest picture of BT.601. A stream says of itself what it is, but `libwebrtc` does
/// not pass it on, so this is where GStreamer draws the line, which encodes for a session.
const SD_HEIGHT: u32 = 576;

pub fn size(frame: &BoxVideoFrame) -> usize {
    frame.buffer.width() as usize * frame.buffer.height() as usize * 4
}

/// Writes a frame's pixels, blue first, four bytes each and no gaps between rows.
pub fn fill(frame: &BoxVideoFrame, pixels: &mut [u8]) {
    let planes = frame.buffer.to_i420();
    let (width, height) = (frame.buffer.width(), frame.buffer.height());
    let (y_stride, u_stride, v_stride) = planes.strides();
    let (y_plane, u_plane, v_plane) = planes.data();
    let image = YuvPlanarImage {
        y_plane,
        y_stride,
        u_plane,
        u_stride,
        v_plane,
        v_stride,
        width,
        height,
    };
    let matrix = if height > SD_HEIGHT {
        YuvStandardMatrix::Bt709
    } else {
        YuvStandardMatrix::Bt601
    };
    // It refuses only planes smaller than they say they are, which the decoder does not make.
    if yuv420_to_bgra(&image, pixels, width * 4, YuvRange::Limited, matrix).is_err() {
        pixels.fill(0);
    }
}
