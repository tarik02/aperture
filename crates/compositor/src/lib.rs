//! The compositor of one session: a headless Wayland server for the session's browser. It
//! owns no screen. Every window is drawn on its own, at the session's viewport size, and
//! whoever watches a window gets its frames, as pixels or where the GPU drew them; input
//! goes to a window by its own coordinates.
//!
//! The Wayland state lives on a thread of its own, behind [`Handle`].

mod cursor;
pub mod data;
mod handlers;
mod input;
mod keymap;
mod render;
mod state;
mod text;

use std::{
    os::fd::BorrowedFd,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

use aperture_vm::Secret;
use smithay::{
    backend::allocator::{Buffer as _, dmabuf::Dmabuf},
    reexports::calloop::{EventLoop, channel},
};
use tokio::sync::{oneshot, watch};

pub use crate::data::{Form, Forms};
use crate::state::{Job, State};

#[derive(Debug, Clone)]
pub struct Config {
    /// Where the Wayland socket is made.
    pub socket: PathBuf,
    pub viewport: Viewport,
    /// The cursor theme the pointer is drawn from, a directory with `cursors` in it. Without
    /// one, only cursors that clients draw themselves can be drawn.
    pub cursor_theme: Option<PathBuf>,
    /// Whether windows are drawn on a GPU, where one works, and clients may share their
    /// GPU buffers. Without, everything is drawn on the CPU.
    pub gpu: bool,
    /// The layouts (DRM format modifiers) of RGBA buffers that whoever takes frames takes
    /// on the GPU: frames are drawn into such, where the GPU does, and stay there.
    pub frame_layouts: Vec<u64>,
    /// In a VM whose host encodes video: what marks the textures of windows that someone
    /// takes as [`HostTextures`].
    pub texture_key: Option<Secret>,
}

/// The size a window without a parent is given, in logical pixels, and how many pixels it
/// draws to each of them. Every such window has its own; one is given the session's until
/// it is given another.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Viewport {
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

impl Viewport {
    /// The longest side of a picture, in pixels: what video encoders take.
    pub const LONGEST: u32 = 4096;
    pub const SMALLEST: u32 = 64;

    /// The viewport as near to this one as windows can be given.
    pub fn bounded(self) -> Self {
        let width = self.width.clamp(Self::SMALLEST, Self::LONGEST);
        let height = self.height.clamp(Self::SMALLEST, Self::LONGEST);
        let most = f64::from(Self::LONGEST) / f64::from(width.max(height));
        let scale = if self.scale.is_finite() {
            self.scale
        } else {
            1.0
        };
        // In the steps clients are told a scale in.
        let scale = (scale.clamp(0.5, most.clamp(0.5, 4.0)) * 120.0).floor() / 120.0;
        Self {
            width,
            height,
            scale,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WindowId(pub u32);

#[derive(Debug, Clone, PartialEq)]
pub struct WindowInfo {
    pub id: WindowId,
    /// The window this one is a dialog of.
    pub parent: Option<WindowId>,
    /// What the window was expected as, see [`Handle::expect`].
    pub tag: Option<String>,
    pub title: String,
    pub app_id: String,
    /// In logical pixels.
    pub width: u32,
    pub height: u32,
    /// How many pixels the window draws to each logical one.
    pub scale: f64,
}

/// A window as drawn: the window's own area, grown right and down by the popups that stick
/// out of it. Its origin is the origin of input coordinates.
pub struct Frame {
    /// In pixels.
    pub width: u32,
    pub height: u32,
    /// How many pixels there are to each logical one.
    pub scale: f64,
    /// Whether the window has drawn at the size it was given. A window that was given
    /// another size since it last drew still has the one before, until it draws again.
    pub sized: bool,
    /// Tightly packed premultiplied RGBA. Empty for a frame that stayed on the GPU, as one
    /// that is taken there does unless someone asked for the window's [`Pixels`].
    pub rgba: Vec<u8>,
    /// The frame where it was drawn, when that is on the GPU and in a layout its takers
    /// take.
    pub buffer: Option<GpuBuffer>,
    /// The frame on the VM's host, while someone holds the window's [`HostTextures`].
    pub texture: Option<HostTexture>,
    /// On the compositor's clock, which starts with it.
    pub time: Duration,
    /// How many pixels changed since the window was first watched, counted up from frame
    /// to frame: by how much it grew between two frames says how much of the picture
    /// changed between them, also when frames in between were skipped. Flicker is not
    /// counted: a small area that changes at a steady beat, as a blinking caret does.
    ///
    /// Counted from the pixels where the frames come with them. A frame that stayed on
    /// the GPU counts for all the window says it drew anew, which is more.
    pub changed: u64,
}

/// A frame on the GPU that drew it, as a dmabuf of RGBA. It is not drawn over while
/// someone holds it.
#[derive(Clone)]
pub struct GpuBuffer {
    dmabuf: Dmabuf,
    #[allow(dead_code)]
    lease: Arc<()>,
}

/// One plane of a [`GpuBuffer`].
pub struct Plane<'a> {
    pub fd: BorrowedFd<'a>,
    pub offset: u32,
    pub stride: u32,
}

impl GpuBuffer {
    /// The DRM format modifier.
    pub fn layout(&self) -> u64 {
        self.dmabuf.format().modifier.into()
    }

    pub fn planes(&self) -> impl Iterator<Item = Plane<'_>> {
        let places = self.dmabuf.offsets().zip(self.dmabuf.strides());
        self.dmabuf
            .handles()
            .zip(places)
            .map(|(fd, (offset, stride))| Plane { fd, offset, stride })
    }
}

/// Held by one who needs a window's frames as pixels in memory; they come so while it is
/// held.
pub struct Pixels(#[allow(dead_code)] Arc<()>);

/// A frame as a texture on the GPU of the VM's host, which is where the guest drew it. The
/// host keeps the last few of each source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostTexture {
    /// The window, for as long as its [`HostTextures`] are held by anyone.
    pub source: u64,
    /// Counted up from one.
    pub generation: u64,
}

/// What names a window's textures on the VM's host.
pub(crate) struct Source {
    id: u64,
    published: AtomicU64,
}

impl Source {
    fn new() -> Self {
        Self {
            // Never zero: the version is among these bits.
            id: uuid::Uuid::new_v4().as_u64_pair().0,
            published: AtomicU64::new(0),
        }
    }

    fn next(&self) -> HostTexture {
        HostTexture {
            source: self.id,
            generation: self.published.fetch_add(1, Ordering::Relaxed) + 1,
        }
    }
}

/// Held by one who has a window encoded on the VM's host; its frames are published there
/// while it is held.
pub struct HostTextures(#[allow(dead_code)] Arc<Source>);

/// A window's frames: the latest one, replaced as the window changes, `None` until the window
/// has content. Closed when the window is.
pub type Frames = watch::Receiver<Option<Arc<Frame>>>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cursor {
    /// The pointer has no image.
    Hidden,
    /// A CSS cursor name.
    Named(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CursorShape {
    Named(&'static str),
    Surface,
}

/// A cursor image at the window's pixel scale, with premultiplied RGBA.
#[derive(Debug, PartialEq, Eq, Hash)]
pub struct CursorSprite {
    pub shape: CursorShape,
    pub width: u32,
    pub height: u32,
    pub hotspot: (i32, i32),
    pub rgba: Vec<u8>,
}

/// Where the cursor's hotspot is, in pixels from the top left of the window's frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PositionedCursor {
    pub window: WindowId,
    pub x: i32,
    pub y: i32,
    pub sprite: Arc<CursorSprite>,
}

/// The cursor on the same clock as the video, including transitions to hidden.
#[derive(Debug, Clone, Default)]
pub struct CursorFrame {
    pub time: Duration,
    pub pointer: Option<PositionedCursor>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Button {
    Left,
    Right,
    Middle,
    Back,
    Forward,
}

/// What a finger on a touchscreen does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchPhase {
    Down,
    Move,
    Up,
    /// Every finger is gone without being lifted: what they were doing is undone.
    Cancel,
}

/// Input to a window. Positions are in the window's logical pixels, from the origin of its
/// frame.
#[derive(Debug, Clone)]
pub enum Input {
    PointerMotion {
        window: WindowId,
        x: f64,
        y: f64,
    },
    PointerButton {
        window: WindowId,
        x: f64,
        y: f64,
        button: Button,
        pressed: bool,
    },
    /// `dx` and `dy` are wheel notches.
    PointerScroll {
        window: WindowId,
        x: f64,
        y: f64,
        dx: f64,
        dy: f64,
    },
    PointerLeave,
    /// A finger on the window, as on a touchscreen. `id` tells the fingers that are down
    /// apart; `x` and `y` are not looked at as it is lifted or cancelled.
    Touch {
        window: WindowId,
        id: u32,
        phase: TouchPhase,
        x: f64,
        y: f64,
    },
    /// A physical key, by its Linux evdev code.
    Key {
        window: WindowId,
        code: u32,
        pressed: bool,
    },
    /// Drops content onto a window, as one who dragged it there would.
    Drop {
        window: WindowId,
        x: f64,
        y: f64,
        content: Forms,
    },
    /// Starts a live drag-and-drop over a window at `(x, y)`.
    DragEnter {
        window: WindowId,
        x: f64,
        y: f64,
        content: Forms,
    },
    /// Moves an active live drag to `(x, y)`.
    DragMove {
        window: WindowId,
        x: f64,
        y: f64,
    },
    /// Cancels an active live drag without dropping.
    DragLeave,
    /// Drops an active live drag at `(x, y)`.
    DragDrop {
        window: WindowId,
        x: f64,
        y: f64,
    },
    /// Text as it is. A field that takes text input gets it whole; anything else gets it
    /// typed through the keymap, without the characters no key produces.
    Text {
        window: WindowId,
        text: String,
        /// The text is still being composed, as an input method's is: it shows in the
        /// field as such, in place of what was being composed before, and text that is
        /// not ends the composing.
        composing: bool,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("window {} not found", .0.0)]
    WindowNotFound(WindowId),
    #[error("window {} has no content yet", .0.0)]
    NoContent(WindowId),
    #[error("render failed: {0}")]
    Render(String),
    #[error("the compositor is not running")]
    Gone,
}

/// The compositor, from other threads. It stops when the last handle is dropped.
#[derive(Clone)]
pub struct Handle {
    jobs: channel::Sender<Job>,
    windows: watch::Receiver<Vec<WindowInfo>>,
    cursor: watch::Receiver<Cursor>,
    cursor_frames: watch::Sender<CursorFrame>,
    clipboard: watch::Receiver<Option<Forms>>,
    render_node: Option<PathBuf>,
    started: Instant,
    thread: Arc<Mutex<Option<JoinHandle<()>>>>,
}

/// Starts the compositor and returns once its socket accepts clients.
pub fn start(config: Config) -> anyhow::Result<Handle> {
    let (jobs, jobs_source) = channel::channel::<Job>();
    let (started, starting) = mpsc::channel();
    let clock = Instant::now();
    let thread = std::thread::Builder::new()
        .name("compositor".into())
        .spawn(move || {
            let built = EventLoop::<State>::try_new()
                .map_err(anyhow::Error::from)
                .and_then(|mut event_loop| {
                    let state = State::new(&mut event_loop, &config, jobs_source, clock)?;
                    Ok((event_loop, state))
                });
            let (mut event_loop, mut state) = match built {
                Ok((event_loop, state)) => {
                    let _ = started.send(Ok((
                        state.windows_tx.subscribe(),
                        state.cursor_tx.subscribe(),
                        state.cursor_frames.clone(),
                        state.clipboard_tx.subscribe(),
                        state.render_node.clone(),
                    )));
                    (event_loop, state)
                }
                Err(err) => {
                    let _ = started.send(Err(err));
                    return;
                }
            };
            if let Err(err) = event_loop.run(None, &mut state, |_| {}) {
                tracing::error!(%err, "the compositor stopped");
            }
        })?;
    let (windows, cursor, cursor_frames, clipboard, render_node) = starting
        .recv()
        .map_err(|_| anyhow::anyhow!("the compositor thread ended while starting"))??;
    Ok(Handle {
        jobs,
        windows,
        cursor,
        cursor_frames,
        clipboard,
        render_node,
        started: clock,
        thread: Arc::new(Mutex::new(Some(thread))),
    })
}

impl Handle {
    /// The windows that have content, bottom to top. The channel closes when the compositor
    /// ends.
    pub fn windows(&self) -> watch::Receiver<Vec<WindowInfo>> {
        self.windows.clone()
    }

    /// The device file of the GPU that draws the windows, which clients are to draw on
    /// too; none when the CPU draws.
    pub fn render_node(&self) -> Option<&Path> {
        self.render_node.as_deref()
    }

    pub fn cursor(&self) -> watch::Receiver<Cursor> {
        self.cursor.clone()
    }

    pub fn cursor_frames(&self) -> watch::Receiver<CursorFrame> {
        self.cursor_frames.subscribe()
    }

    /// A window is drawn only while someone holds its frames.
    pub async fn frames(&self, window: WindowId) -> Result<Frames, Error> {
        let (frames, _) = self.watch(window, false).await?;
        Ok(frames)
    }

    /// Watches a window's frames, optionally reading them back as pixels in memory from
    /// the first frame without a second roundtrip. Renders immediately if the window
    /// already has content.
    pub async fn watch(
        &self,
        window: WindowId,
        read_back: bool,
    ) -> Result<(Frames, Option<Pixels>), Error> {
        self.call(move |state| state.watch(window, read_back))
            .await?
    }

    /// See [`Pixels`]. The window's next frame comes at once, with them.
    pub async fn pixels(&self, window: WindowId) -> Result<Pixels, Error> {
        self.call(move |state| state.read_back(window)).await?
    }

    /// See [`HostTextures`]. The window's next frame comes at once, published, unless the
    /// last one was. None where no host takes them.
    pub async fn host_textures(&self, window: WindowId) -> Result<Option<HostTextures>, Error> {
        self.call(move |state| state.publish(window)).await?
    }

    /// Publishes the window's latest frame again, as the host no longer has `lost`. Nothing
    /// is done when there is a later frame than that.
    pub fn republish(&self, window: WindowId, lost: HostTexture) {
        self.submit(move |state| state.republish(window, lost));
    }

    pub async fn screenshot(&self, window: WindowId) -> Result<Frame, Error> {
        self.call(move |state| state.screenshot(window)).await?
    }

    /// Ends the compositor and waits until it has: its clients lose their display. A
    /// process is to do this before it exits, as the GPU's driver is torn down with the
    /// process and the compositor must not still be drawing with it then.
    pub fn stop(&self) {
        self.submit(|state| state.stop());
        let thread = self.thread.lock().expect("not poisoned").take();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
    }

    /// What the session's clients last copied; none before they did.
    pub fn clipboard(&self) -> watch::Receiver<Option<Forms>> {
        self.clipboard.clone()
    }

    /// Puts content on the session's clipboard, for its clients to paste.
    pub fn set_clipboard(&self, forms: Forms) {
        self.submit(move |state| state.set_clipboard(forms));
    }

    pub fn input(&self, input: Input) {
        self.submit(move |state| state.input(input));
    }

    /// Raises the window and gives it the keyboard.
    pub fn focus(&self, window: WindowId) {
        self.submit(move |state| {
            if let Ok(window) = state.window(window) {
                state.focus_window(&window);
            }
        });
    }

    /// Tags the next window that opens with `tag`, so whoever is about to make the client
    /// open one can tell it from the others. Where `viewport` is given, the window starts
    /// with that viewport on its first configure instead of the compositor's default. One
    /// window is expected at a time. Done once the compositor has the tag: a window the
    /// client is asked to open after it would otherwise come to the compositor first now
    /// and then, and open untagged.
    pub async fn expect(&self, tag: String, viewport: Option<Viewport>) -> Result<(), Error> {
        let viewport = viewport.map(Viewport::bounded);
        self.call(move |state| state.expected = Some((tag, viewport)))
            .await
    }

    /// Stops expecting the window tagged `tag`, when it has not opened yet.
    pub fn forget(&self, tag: String) {
        self.submit(move |state| {
            if state
                .expected
                .as_ref()
                .is_some_and(|(expected, _)| expected == &tag)
            {
                state.expected = None;
            }
        });
    }

    /// Now, on the clock frames are stamped with.
    pub fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }

    /// Gives a window its own viewport, as near to this one as it can be given.
    pub fn set_viewport(&self, window: WindowId, viewport: Viewport) {
        self.submit(move |state| state.set_viewport(window, viewport.bounded()));
    }

    fn submit(&self, job: impl FnOnce(&mut State) + Send + 'static) {
        let _ = self.jobs.send(Box::new(job));
    }

    async fn call<T: Send + 'static>(
        &self,
        job: impl FnOnce(&mut State) -> T + Send + 'static,
    ) -> Result<T, Error> {
        let (reply, answer) = oneshot::channel();
        self.jobs
            .send(Box::new(move |state| {
                let _ = reply.send(job(state));
            }))
            .map_err(|_| Error::Gone)?;
        answer.await.map_err(|_| Error::Gone)
    }
}
