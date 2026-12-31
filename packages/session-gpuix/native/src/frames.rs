//! The frames of a video track, from the thread that decodes them to JavaScript's. They become
//! pixels on a thread between the two, and only the latest one counts: what is late is not
//! worth showing.

use std::{
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

use futures::{
    FutureExt, Stream, StreamExt,
    channel::{mpsc, oneshot},
    executor::block_on,
    select,
};
use libwebrtc::{
    video_frame::BoxVideoFrame, video_stream::native::NativeVideoStream, video_track::RtcVideoTrack,
};
use napi::{
    Env, Result,
    bindgen_prelude::{Buffer, BufferSlice, FnArgs, FromNapiValue, Function, ToNapiValue},
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;

use crate::pixels;

struct Picture {
    width: u32,
    height: u32,
    /// Memory that JavaScript sees too, once it was shown a picture in it. It reads that within
    /// `Watching::read` alone, while nothing here writes to it.
    pixels: Buffer,
    decoded: Instant,
}

#[derive(Default)]
struct Pictures {
    /// The last one, whether or not it was shown; none while JavaScript reads it.
    latest: Option<Picture>,
    /// Memory to write the next ones to.
    spare: Vec<Buffer>,
}

impl Pictures {
    fn keep(&mut self, picture: Picture) {
        self.spare
            .retain(|spare| spare.len() == picture.pixels.len());
        let before = self.latest.replace(picture);
        self.reuse(before);
    }

    fn reuse(&mut self, picture: Option<Picture>) {
        self.spare.extend(picture.map(|picture| picture.pixels));
    }
}

type Tell = ThreadsafeFunction<(), (), (), napi::Status, false, true>;

struct Watcher {
    tell: Tell,
    /// It was told of a picture and has not come for it yet.
    told: AtomicBool,
}

impl Watcher {
    fn tell(&self) {
        if !self.told.swap(true, Ordering::AcqRel) {
            self.tell.call((), ThreadsafeFunctionCallMode::NonBlocking);
        }
    }
}

#[derive(Default)]
struct Shared {
    pictures: Mutex<Pictures>,
    watchers: Mutex<Vec<Arc<Watcher>>>,
}

impl Shared {
    fn pictures(&self) -> MutexGuard<'_, Pictures> {
        self.pictures.lock().expect("not poisoned")
    }

    fn watchers(&self) -> MutexGuard<'_, Vec<Arc<Watcher>>> {
        self.watchers.lock().expect("not poisoned")
    }

    fn show(&self, frame: &BoxVideoFrame) {
        let decoded = Instant::now();
        let size = pixels::size(frame);
        let spare = self.pictures().spare.pop();
        let mut memory = spare
            .filter(|spare| spare.len() == size)
            .unwrap_or_else(|| vec![0; size].into());
        pixels::fill(frame, &mut memory);
        self.pictures().keep(Picture {
            width: frame.buffer.width(),
            height: frame.buffer.height(),
            pixels: memory,
            decoded,
        });
        for watcher in self.watchers().iter() {
            watcher.tell();
        }
    }
}

/// Takes a track's frames for as long as it is held.
pub struct Feed {
    shared: Arc<Shared>,
    watched: mpsc::UnboundedSender<()>,
    _held: oneshot::Sender<()>,
}

impl Feed {
    pub fn of(track: RtcVideoTrack) -> Self {
        Self::from(move || NativeVideoStream::new(track))
    }

    /// Of a stream that is opened on the feed's own thread.
    pub fn from<Frames>(open: impl FnOnce() -> Frames + Send + 'static) -> Self
    where
        Frames: Stream<Item = BoxVideoFrame> + Unpin + Send,
    {
        let shared = Arc::<Shared>::default();
        let (watched, mut news) = mpsc::unbounded::<()>();
        let (held, released) = oneshot::channel::<()>();
        let feeding = shared.clone();
        let feed = async move {
            let mut frames = open().fuse();
            let mut released = released.fuse();
            // A page that rests sends no more frames: whoever comes later is shown the last one.
            let mut last = None;
            loop {
                select! {
                    frame = frames.next() => match frame {
                        Some(frame) => last = Some(frame),
                        None => break,
                    },
                    _ = news.next() => {}
                    _ = released => break,
                }
                if let Some(frame) = &last
                    && !feeding.watchers().is_empty()
                {
                    feeding.show(frame);
                }
            }
        };
        // Without its thread there is no video, and nobody to tell but who looks at the picture.
        let _ = std::thread::Builder::new()
            .name("webrtc-video".to_owned())
            .spawn(move || block_on(feed));
        Self {
            shared,
            watched,
            _held: held,
        }
    }

    pub fn watch(&self, tell: Function<(), ()>) -> Result<Watching> {
        let tell = tell
            .build_threadsafe_function()
            .callee_handled::<false>()
            .weak::<true>()
            .build()?;
        let watcher = Arc::new(Watcher {
            tell,
            told: AtomicBool::new(false),
        });
        self.shared.watchers().push(watcher.clone());
        // Its thread ends with the track, and there is nothing to show then.
        let _ = self.watched.unbounded_send(());
        Ok(Watching {
            shared: self.shared.clone(),
            watcher,
        })
    }
}

/// Somebody who looks at a video track, until `stop`.
#[napi]
pub struct Watching {
    shared: Arc<Shared>,
    watcher: Arc<Watcher>,
}

#[napi]
impl Watching {
    /// Shows the latest picture, if there is one: its pixels, blue first, are there within the
    /// call alone, and are written over after it. `age` is how many milliseconds ago it was
    /// decoded.
    #[napi(
        ts_args_type = "show: (width: number, height: number, pixels: Buffer, age: number) => void"
    )]
    pub fn read(
        &self,
        env: Env,
        show: Function<FnArgs<(u32, u32, BufferSlice, f64)>, ()>,
    ) -> Result<()> {
        self.watcher.told.store(false, Ordering::Release);
        let Some(mut picture) = self.shared.pictures().latest.take() else {
            return Ok(());
        };
        // Safety: both are JavaScript's view of the same memory, which each keeps.
        let seen = unsafe {
            let seen = Buffer::to_napi_value(env.raw(), picture.pixels)?;
            picture.pixels = Buffer::from_napi_value(env.raw(), seen)?;
            BufferSlice::from_napi_value(env.raw(), seen)?
        };
        let age = picture.decoded.elapsed().as_secs_f64() * 1000.0;
        let shown = show.call((picture.width, picture.height, seen, age).into());
        let mut pictures = self.shared.pictures();
        if pictures.latest.is_none() {
            pictures.latest = Some(picture);
        } else {
            pictures.reuse(Some(picture));
        }
        shown
    }

    #[napi]
    pub fn stop(&self) {
        self.shared
            .watchers()
            .retain(|watcher| !Arc::ptr_eq(watcher, &self.watcher));
    }
}
