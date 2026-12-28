//! Hands the frames of a video track to the app, each as it is decoded.

use std::ffi::c_void;

use futures::{channel::oneshot, future::Either, StreamExt};
use libwebrtc::{
    native::yuv_helper, video_frame::BoxVideoFrame, video_stream::native::NativeVideoStream,
    video_track::RtcVideoTrack,
};

use crate::{
    abi::{Frame, Text},
    events,
};

/// Takes a track's frames for as long as it is held.
pub struct Taking(#[allow(dead_code)] oneshot::Sender<()>);

pub fn take(track: RtcVideoTrack) -> Taking {
    let (held, mut released) = oneshot::channel();
    let id = track.id();
    // Without its thread there is no video, and nobody to tell but who looks at the picture.
    let _ = std::thread::Builder::new()
        .name("webrtc-video".to_owned())
        .spawn(move || {
            futures::executor::block_on(async move {
                let mut frames = NativeVideoStream::new(track);
                while let Either::Left((Some(frame), _)) =
                    futures::future::select(frames.next(), &mut released).await
                {
                    let told = Frame {
                        width: frame.buffer.width(),
                        height: frame.buffer.height(),
                        pixel_buffer: pixel_buffer(&frame),
                        source: (&raw const frame).cast(),
                        fill,
                    };
                    (events().frame)(Text::of(&id), &told);
                }
                (events().frame)(Text::of(&id), std::ptr::null());
            });
        });
    Taking(held)
}

#[cfg(target_os = "macos")]
fn pixel_buffer(frame: &BoxVideoFrame) -> *mut c_void {
    let native = frame.buffer.as_native();
    native.map_or(std::ptr::null_mut(), |native| native.get_cv_pixel_buffer())
}

#[cfg(not(target_os = "macos"))]
fn pixel_buffer(_frame: &BoxVideoFrame) -> *mut c_void {
    std::ptr::null_mut()
}

/// See [`Frame::fill`].
unsafe extern "C" fn fill(source: *const c_void, pixels: *mut u8) {
    // Safety: the source of a frame is the frame here, and it is there within the call.
    let frame = unsafe { &*source.cast::<BoxVideoFrame>() };
    let planes = frame.buffer.to_i420();
    let (width, height) = (frame.buffer.width(), frame.buffer.height());
    let size = width as usize * height as usize * 4;
    // Safety: whoever asks has room for as many pixels as the frame says it has.
    let pixels = unsafe { std::slice::from_raw_parts_mut(pixels, size) };
    let (stride_y, stride_u, stride_v) = planes.strides();
    let (y, u, v) = planes.data();
    // The name is of the order in a word, whose lowest byte comes first.
    yuv_helper::i420_to_argb(
        y,
        stride_y,
        u,
        stride_u,
        v,
        stride_v,
        pixels,
        width * 4,
        width as i32,
        height as i32,
    );
}
