//! The latest frame of each video track, from the thread that decodes it to the views that
//! show it. A frame nobody came to show is replaced by the next one: what is late is not
//! worth showing.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
};

use futures::{channel::oneshot, future::Either, StreamExt};
use gpui::RenderImage;
use libwebrtc::{
    native::yuv_helper, video_frame::BoxVideoFrame, video_stream::native::NativeVideoStream,
    video_track::RtcVideoTrack,
};
use log::warn;

#[derive(Clone)]
pub enum Frame {
    /// As the system's decoder left it on the GPU, which draws it from there.
    #[cfg(target_os = "macos")]
    Decoded(Arc<BoxVideoFrame>),
    Image(Arc<RenderImage>),
}

#[derive(Default)]
pub struct Feed {
    latest: Mutex<Option<Frame>>,
    watchers: Mutex<Vec<async_channel::Sender<()>>>,
}

impl Feed {
    pub fn latest(&self) -> Option<Frame> {
        self.latest.lock().expect("not poisoned").clone()
    }

    /// Hears of every frame, or of several at once where it is slow to listen.
    pub fn watch(&self) -> async_channel::Receiver<()> {
        let (told, news) = async_channel::bounded(1);
        self.watchers.lock().expect("not poisoned").push(told);
        news
    }

    fn show(&self, frame: Option<Frame>) {
        *self.latest.lock().expect("not poisoned") = frame;
        self.watchers
            .lock()
            .expect("not poisoned")
            .retain(|watcher| {
                // One that has not taken the last word yet will find this frame.
                !matches!(
                    watcher.try_send(()),
                    Err(async_channel::TrySendError::Closed(()))
                )
            });
    }
}

/// The feeds by the ids of their tracks. A view may ask for one before the track is there.
static FEEDS: LazyLock<Mutex<HashMap<String, Arc<Feed>>>> = LazyLock::new(Mutex::default);

pub fn feed(track: &str) -> Arc<Feed> {
    let mut feeds = FEEDS.lock().expect("not poisoned");
    // Those that nobody holds any more are let go as others are asked for.
    feeds.retain(|_, feed| Arc::strong_count(feed) > 1);
    feeds.entry(track.to_owned()).or_default().clone()
}

/// Takes a track's frames for as long as it is held.
pub struct Taking(#[allow(dead_code)] oneshot::Sender<()>);

pub fn take(track: RtcVideoTrack) -> Taking {
    let (held, mut released) = oneshot::channel();
    let feed = feed(&track.id());
    let taken = std::thread::Builder::new()
        .name("webrtc-video".to_owned())
        .spawn(move || {
            futures::executor::block_on(async move {
                let mut frames = NativeVideoStream::new(track);
                while let Either::Left((Some(frame), _)) =
                    futures::future::select(frames.next(), &mut released).await
                {
                    feed.show(Some(shown(frame)));
                }
                feed.show(None);
            });
        });
    if let Err(err) = taken {
        warn!("no video: its thread was not started: {err}");
    }
    Taking(held)
}

/// A frame as a view shows it.
fn shown(frame: BoxVideoFrame) -> Frame {
    #[cfg(target_os = "macos")]
    if crate::view::pixels(&frame).is_some() {
        return Frame::Decoded(Arc::new(frame));
    }
    Frame::Image(Arc::new(image(&frame)))
}

/// A frame as pixels in memory, in the order GPUI has them: blue first.
fn image(frame: &BoxVideoFrame) -> RenderImage {
    let planes = frame.buffer.to_i420();
    let (width, height) = (frame.buffer.width(), frame.buffer.height());
    let (stride_y, stride_u, stride_v) = planes.strides();
    let (y, u, v) = planes.data();
    let mut pixels = vec![0; width as usize * height as usize * 4];
    // The name is of the order in a word, whose lowest byte comes first.
    yuv_helper::i420_to_argb(
        y,
        stride_y,
        u,
        stride_u,
        v,
        stride_v,
        &mut pixels,
        width * 4,
        width as i32,
        height as i32,
    );
    let buffer = image::RgbaImage::from_raw(width, height, pixels)
        .expect("the pixels are as many as the size says");
    RenderImage::new(vec![image::Frame::new(buffer)])
}
