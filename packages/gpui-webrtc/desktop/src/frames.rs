//! The latest frame of each video track, from the thread that decodes it to the views that
//! show it. A frame nobody came to show is replaced by the next one: what is late is not
//! worth showing.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
};

use gpui::RenderImage;

use crate::abi;

#[derive(Clone)]
pub enum Frame {
    /// As the system's decoder left it on the GPU, which draws it from there.
    #[cfg(target_os = "macos")]
    Decoded(Arc<decoded::Pixels>),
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

/// The feeds by the ids of their tracks, of which one is there for as long as its track or
/// a view of it. A view may ask for one before the track has a frame.
static FEEDS: LazyLock<Mutex<HashMap<String, Arc<Feed>>>> = LazyLock::new(Mutex::default);

pub fn feed(track: &str) -> Arc<Feed> {
    let mut feeds = FEEDS.lock().expect("not poisoned");
    feeds.entry(track.to_owned()).or_default().clone()
}

/// See [`abi::Events::frame`].
pub extern "C" fn on_frame(track: abi::Text, frame: *const abi::Frame) {
    // Safety: within the call.
    let (track, frame) = unsafe { (track.read(), frame.as_ref()) };
    feed(&track).show(frame.map(taken));
    if frame.is_none() {
        FEEDS.lock().expect("not poisoned").remove(&track);
    }
}

/// A frame as a view shows it, which outlasts the call it came with.
fn taken(frame: &abi::Frame) -> Frame {
    #[cfg(target_os = "macos")]
    if let Some(pixels) = decoded::Pixels::of(frame) {
        return Frame::Decoded(Arc::new(pixels));
    }
    let size = frame.width as usize * frame.height as usize * 4;
    let mut pixels = Vec::<u8>::with_capacity(size);
    // Safety: there is room for as many as are written, which is all of them.
    unsafe {
        (frame.fill)(frame.source, pixels.as_mut_ptr());
        pixels.set_len(size);
    }
    let buffer = image::RgbaImage::from_raw(frame.width, frame.height, pixels)
        .expect("the pixels are as many as the size says");
    Frame::Image(Arc::new(RenderImage::new(vec![image::Frame::new(buffer)])))
}

#[cfg(target_os = "macos")]
pub mod decoded {
    use std::{cell::RefCell, ptr::NonNull};

    use objc2_core_foundation::CFRetained;
    use objc2_core_video::{
        kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, CVPixelBuffer,
        CVPixelBufferGetPixelFormatType,
    };

    use crate::{abi, matrix::Matrix};

    thread_local! {
        /// The frames of a track come on a thread of its own.
        static MATRIX: RefCell<Matrix> = RefCell::default();
    }

    pub struct Pixels(CFRetained<CVPixelBuffer>);

    // Safety: it is counted atomically, and nobody writes to one that was decoded.
    unsafe impl Send for Pixels {}
    unsafe impl Sync for Pixels {}

    impl Pixels {
        /// None for a frame in memory, and for one in another layout than GPUI draws.
        pub fn of(frame: &abi::Frame) -> Option<Self> {
            let buffer = NonNull::new(frame.pixel_buffer.cast::<CVPixelBuffer>())?;
            // Safety: it is there within the call, and retained for after it.
            let buffer = unsafe { CFRetained::retain(buffer) };
            let format = CVPixelBufferGetPixelFormatType(&buffer);
            (format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)
                .then(|| Self(MATRIX.with_borrow_mut(|matrix| matrix.drawable(buffer))))
        }

        pub fn buffer(&self) -> CFRetained<CVPixelBuffer> {
            self.0.clone()
        }
    }
}
