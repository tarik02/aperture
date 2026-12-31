//! Decoded frames as pixels.

use libwebrtc::video_frame::BoxVideoFrame;
use yuv::{YuvPlanarImage, YuvRange, YuvStandardMatrix, yuv420_to_bgra};

pub fn size(frame: &BoxVideoFrame) -> usize {
    frame.buffer.width() as usize * frame.buffer.height() as usize * 4
}

/// The highest picture of BT.601. A stream says of itself what it is, but `libwebrtc` does
/// not pass it on, so this is where GStreamer draws the line, which encodes for a session.
const SD_HEIGHT: u32 = 576;

fn usual_matrix(height: u32) -> YuvStandardMatrix {
    if height > SD_HEIGHT {
        YuvStandardMatrix::Bt709
    } else {
        YuvStandardMatrix::Bt601
    }
}

/// Writes a frame's pixels, blue first, four bytes each and no gaps between rows.
pub fn fill(frame: &BoxVideoFrame, pixels: &mut [u8]) {
    #[cfg(target_os = "macos")]
    if decoded::fill(frame, pixels) {
        return;
    }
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
    let (range, matrix) = (YuvRange::Limited, usual_matrix(height));
    // It refuses only planes smaller than they say they are, which the decoder does not make.
    if yuv420_to_bgra(&image, pixels, width * 4, range, matrix).is_err() {
        pixels.fill(0);
    }
}

/// Frames as the system's decoder leaves them on a Mac, in memory that the GPU has too.
#[cfg(target_os = "macos")]
mod decoded {
    use std::ptr::{NonNull, null_mut};

    use libwebrtc::video_frame::BoxVideoFrame;
    use objc2_core_foundation::CFType;
    use objc2_core_video::{
        CVPixelBuffer, CVPixelBufferGetBaseAddressOfPlane, CVPixelBufferGetBytesPerRowOfPlane,
        CVPixelBufferGetPixelFormatType, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags,
        CVPixelBufferUnlockBaseAddress, kCVImageBufferYCbCrMatrix_ITU_R_601_4,
        kCVImageBufferYCbCrMatrix_ITU_R_709_2, kCVImageBufferYCbCrMatrixKey,
        kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
        kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVReturnSuccess,
    };
    use yuv::{YuvBiPlanarImage, YuvConversionMode, YuvRange, YuvStandardMatrix, yuv_nv12_to_bgra};

    /// False for a frame that is in other memory, or in another layout.
    pub fn fill(frame: &BoxVideoFrame, pixels: &mut [u8]) -> bool {
        let native = frame.buffer.as_native();
        let buffer = native.map_or(null_mut(), |native| native.get_cv_pixel_buffer());
        // Safety: it is there for as long as the frame.
        let Some(buffer) =
            NonNull::new(buffer.cast::<CVPixelBuffer>()).map(|buffer| unsafe { buffer.as_ref() })
        else {
            return false;
        };
        let range = match CVPixelBufferGetPixelFormatType(buffer) {
            format if format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange => YuvRange::Full,
            format if format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange => {
                YuvRange::Limited
            }
            _ => return false,
        };
        let (width, height) = (frame.buffer.width(), frame.buffer.height());
        let locked = CVPixelBufferLockFlags::ReadOnly;
        // Safety: it is unlocked below, once nobody reads it.
        if unsafe { CVPixelBufferLockBaseAddress(buffer, locked) } != kCVReturnSuccess {
            return false;
        }
        let plane = |index: usize, rows: u32| {
            let stride = CVPixelBufferGetBytesPerRowOfPlane(buffer, index);
            let base = CVPixelBufferGetBaseAddressOfPlane(buffer, index).cast::<u8>();
            // Safety: a plane has as many bytes in as many rows for as long as it is locked.
            let bytes = unsafe { std::slice::from_raw_parts(base, stride * rows as usize) };
            (bytes, stride as u32)
        };
        let (y_plane, y_stride) = plane(0, height);
        let (uv_plane, uv_stride) = plane(1, height.div_ceil(2));
        let image = YuvBiPlanarImage {
            y_plane,
            y_stride,
            uv_plane,
            uv_stride,
            width,
            height,
        };
        let filled = yuv_nv12_to_bgra(
            &image,
            pixels,
            width * 4,
            range,
            matrix(buffer).unwrap_or_else(|| super::usual_matrix(height)),
            YuvConversionMode::Balanced,
        );
        // Safety: it was locked so above.
        unsafe { CVPixelBufferUnlockBaseAddress(buffer, locked) };
        filled.is_ok()
    }

    /// What the stream said of itself.
    fn matrix(buffer: &CVPixelBuffer) -> Option<YuvStandardMatrix> {
        // Safety: the keys and the values are the system's, and nobody asks for the mode.
        let (told, sd, hd): (_, &CFType, &CFType) = unsafe {
            (
                buffer.attachment(kCVImageBufferYCbCrMatrixKey, null_mut())?,
                kCVImageBufferYCbCrMatrix_ITU_R_601_4,
                kCVImageBufferYCbCrMatrix_ITU_R_709_2,
            )
        };
        match &*told {
            told if told == sd => Some(YuvStandardMatrix::Bt601),
            told if told == hd => Some(YuvStandardMatrix::Bt709),
            _ => None,
        }
    }
}
