use std::{
    collections::HashMap,
    io::Read,
    path::PathBuf,
    sync::{
        Arc, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use anyhow::Context;
use smithay::{
    desktop::{
        PopupKind, PopupManager, Space, Window, find_popup_root_surface,
        utils::OutputPresentationFeedback,
    },
    input::{Seat, SeatState, keyboard::XkbConfig, pointer::CursorImageStatus},
    output::{Mode, Output, PhysicalProperties, Subpixel},
    reexports::{
        calloop::{
            EventLoop, Interest, LoopHandle, LoopSignal, PostAction,
            channel::{self, Event},
            generic::Generic,
            timer::{TimeoutAction, Timer},
        },
        wayland_protocols::{
            wp::presentation_time::server::wp_presentation_feedback,
            xdg::shell::server::xdg_toplevel,
        },
        wayland_server::{
            Display, DisplayHandle, ListeningSocket,
            backend::{self, ClientData, DisconnectReason},
            protocol::{wl_data_device_manager::DndAction, wl_surface::WlSurface},
        },
    },
    utils::{Clock, Monotonic, Transform},
    wayland::{
        compositor::{
            CompositorClientState, CompositorState, SurfaceData, TraversalAction, get_parent,
            send_surface_state, with_states, with_surface_tree_downward,
        },
        cursor_shape::CursorShapeManagerState,
        dmabuf::{DmabufFeedbackBuilder, DmabufState},
        fractional_scale::{FractionalScaleManagerState, with_fractional_scale},
        output::OutputManagerState,
        presentation::{PresentationState, Refresh},
        selection::{
            data_device::{
                DataDeviceState, request_data_device_client_selection, set_data_device_selection,
            },
            primary_selection::PrimarySelectionState,
        },
        shell::xdg::{
            ToplevelSurface, XdgShellState, XdgToplevelSurfaceData, decoration::XdgDecorationState,
        },
        shm::ShmState,
        viewporter::ViewporterState,
    },
};
use tokio::sync::watch;
use tracing::{info, warn};

use crate::{
    Config, Cursor, CursorFrame, CursorSprite, Error, Frame, Frames, HostTexture, HostTextures,
    Pixels, PositionedCursor, Source, Viewport, WindowId, WindowInfo,
    cursor::Theme,
    data::{self, Form, Forms},
    keymap::KeyTable,
    render::{Change, Renderer, Takers, WindowFrame},
    text::TextInput,
};

/// How long a key is down in the session before it writes again, in milliseconds. A key
/// goes down and comes up as whoever presses it says, over a network: the time between
/// the two here is the time it was held there and what the way took longer for the one
/// than for the other, and a key that writes again after a fifth of a second, as a
/// desktop's own may, wrote a letter twice or more whenever that came to as much.
const KEY_REPEATS_AFTER_MS: i32 = 600;
const KEY_REPEATS_A_SECOND: i32 = 25;

/// Windows are told to draw, and drawn, this often.
const REFRESH: i32 = 60_000;
const FRAME_INTERVAL: Duration = Duration::from_nanos(1_000_000_000_000 / REFRESH as u64);

/// The slowest a small area changes over and over for it to be a flicker rather than
/// something moving.
const FLICKER_BEAT_AT_LEAST: Duration = Duration::from_millis(150);
/// A flicker is at most this share of the picture: 1 in this many pixels.
const FLICKER_AT_MOST: u64 = 50;

/// Tells flicker from change: the same small area changing at a steady beat, as a blinking
/// caret or a ticking clock does. Nothing happens on a page that only flickers.
#[derive(Default)]
struct Flicker {
    /// The last change, and when it came.
    last: Option<(Change, Instant)>,
    /// How long after the change before it the last one came, where both were of one area.
    beat: Option<Duration>,
}

impl Flicker {
    /// Whether the change is one more beat of a flicker. The first two changes of an area
    /// are not: a beat is known only once it has repeated.
    fn is(&mut self, change: Change, whole: u64, now: Instant) -> bool {
        let area = |change: &Change| (change.left, change.top, change.right, change.bottom);
        let small = change.area() * FLICKER_AT_MOST <= whole;
        let beat = match &self.last {
            Some((last, at)) if small && area(last) == area(&change) => Some(now - *at),
            _ => None,
        };
        let steady = beat.zip(self.beat).is_some_and(|(beat, before)| {
            beat >= FLICKER_BEAT_AT_LEAST && beat.abs_diff(before) <= before / 4
        });
        self.last = Some((change, now));
        self.beat = beat;
        steady
    }
}

/// Work executed on the compositor thread, which owns all Wayland state.
pub type Job = Box<dyn FnOnce(&mut State) + Send>;

/// A window someone watches: its image, and where its frames go.
struct Watched {
    frame: Option<WindowFrame>,
    /// Pixels that changed since the window was first watched, flicker apart.
    changed: u64,
    flicker: Flicker,
    frames: watch::Sender<Option<Arc<Frame>>>,
    /// Held by those who need the frames in memory, see [`Pixels`].
    pixels: Arc<()>,
    /// Held by those who have the frames encoded on the VM's host, see [`HostTextures`].
    source: Weak<Source>,
}

impl Watched {
    fn new() -> Self {
        Self {
            frame: None,
            changed: 0,
            flicker: Flicker::default(),
            frames: watch::Sender::new(None),
            pixels: Arc::new(()),
            source: Weak::new(),
        }
    }
}

pub struct State {
    start: Instant,
    pub display_handle: DisplayHandle,
    stop: LoopSignal,

    /// Every window is mapped at the origin: windows have no shared screen, the space only
    /// tracks stacking and activation.
    pub space: Space<Window>,
    pub popups: PopupManager,
    pub output: Output,
    pub renderer: Renderer,
    /// The device file of the GPU that draws, if one does.
    pub render_node: Option<PathBuf>,
    pub dmabuf_state: DmabufState,
    pub key_table: KeyTable,
    /// The viewport of windows that were given none of their own.
    pub viewport: Viewport,
    pub(crate) viewports: HashMap<WindowId, Viewport>,
    /// The tag and initial viewport of the next window to open, see `Handle::expect`.
    pub expected: Option<(String, Option<Viewport>)>,
    /// The pointer's image, as the client under it last set it.
    cursor_status: CursorImageStatus,
    cursor_theme: Theme,
    cursor_sprite: Option<(f64, Option<Arc<CursorSprite>>)>,
    /// The window the pointer is over.
    pub pointer_window: Option<WindowId>,
    watched: HashMap<WindowId, Watched>,
    pub windows_tx: watch::Sender<Vec<WindowInfo>>,
    pub cursor_tx: watch::Sender<Cursor>,
    pub cursor_frames: watch::Sender<CursorFrame>,
    /// What a client last copied.
    pub clipboard_tx: watch::Sender<Option<Forms>>,
    /// How many times the clipboard changed hands: what is read from a client that is no
    /// longer the one that holds it is out of date.
    clipboard_changes: Arc<AtomicU64>,
    pub idle: LoopHandle<'static, Self>,
    /// What is dragged onto a window, from `Input::Drop` until the window has taken it.
    pub dropping: Option<Forms>,
    /// It is still held: not dropped yet.
    pub drop_held: bool,
    /// Whether the active drag is driven live by `Input::Drag*` rather than a one-shot `Input::Drop`.
    pub live_drag: bool,
    /// How many motion events were delivered during the active live drag.
    pub drag_motions: u32,
    /// Whether the target window accepted an offered MIME type for the active drop.
    pub drop_accepted: bool,
    /// The action the target window negotiated for the active drop.
    pub drop_action: DndAction,
    /// Counts each `Input::Drop`, so a timer from an earlier drag never acts on a later one.
    pub drop_seq: u64,
    next_window_id: u32,
    /// Frames presented, which clients compare against the refresh rate.
    presented: u64,
    /// The clock presentation feedback reports times in.
    clock: Clock<Monotonic>,

    pub compositor_state: CompositorState,
    pub xdg_shell_state: XdgShellState,
    pub shm_state: ShmState,
    pub seat_state: SeatState<State>,
    pub data_device_state: DataDeviceState,
    pub primary_selection_state: PrimarySelectionState,
    pub seat: Seat<Self>,
    _output_manager_state: OutputManagerState,
    _cursor_shape_state: CursorShapeManagerState,
    _viewporter_state: ViewporterState,
    _fractional_scale_state: FractionalScaleManagerState,
    _presentation_state: PresentationState,
    _decoration_state: XdgDecorationState,
    pub text_input: TextInput,
}

impl State {
    pub fn new(
        event_loop: &mut EventLoop<'static, Self>,
        config: &Config,
        jobs: channel::Channel<Job>,
        start: Instant,
    ) -> anyhow::Result<Self> {
        let display: Display<Self> = Display::new()?;
        let dh = display.handle();

        let compositor_state = CompositorState::new::<Self>(&dh);
        let xdg_shell_state = XdgShellState::new::<Self>(&dh);
        let shm_state = ShmState::new::<Self>(&dh, vec![]);
        let output_manager_state = OutputManagerState::new_with_xdg_output::<Self>(&dh);
        let data_device_state = DataDeviceState::new::<Self>(&dh);
        let primary_selection_state = PrimarySelectionState::new::<Self>(&dh);
        let cursor_shape_state = CursorShapeManagerState::new::<Self>(&dh);
        let viewporter_state = ViewporterState::new::<Self>(&dh);
        let clock = Clock::<Monotonic>::new();
        let presentation_state = PresentationState::new::<Self>(&dh, clock.id() as u32);
        let decoration_state = XdgDecorationState::new::<Self>(&dh);
        TextInput::start(&dh);

        let mut seat_state = SeatState::new();
        let mut seat = seat_state.new_wl_seat(&dh, "aperture");
        // Layouts come from XKB_DEFAULT_LAYOUT etc., e.g. `us,ua`.
        seat.add_keyboard(
            XkbConfig::default(),
            KEY_REPEATS_AFTER_MS,
            KEY_REPEATS_A_SECOND,
        )
        .context("failed to create the keyboard")?;
        seat.add_pointer();
        // A browser takes fingers as its own on a touchscreen: it scrolls, flings and
        // zooms by them, and pages get touch events.
        seat.add_touch();

        let output = Output::new(
            "aperture-0".into(),
            PhysicalProperties {
                size: (0, 0).into(),
                subpixel: Subpixel::Unknown,
                make: "aperture".into(),
                model: "virtual".into(),
            },
        );
        output.create_global::<Self>(&dh);
        let mut space = Space::default();
        space.map_output(&output, (0, 0));

        let handle = event_loop.handle();
        let socket = ListeningSocket::bind_absolute(config.socket.clone())
            .with_context(|| format!("failed to bind {}", config.socket.display()))?;
        handle
            .insert_source(
                Generic::new(
                    socket,
                    Interest::READ,
                    smithay::reexports::calloop::Mode::Level,
                ),
                |_, socket, state: &mut Self| {
                    while let Some(stream) = socket.accept()? {
                        if let Err(err) = state
                            .display_handle
                            .insert_client(stream, Arc::new(ClientState::default()))
                        {
                            warn!(?err, "failed to insert a client");
                        }
                    }
                    Ok(PostAction::Continue)
                },
            )
            .map_err(|err| anyhow::anyhow!("failed to insert the socket source: {err}"))?;
        handle
            .insert_source(
                Generic::new(
                    display,
                    Interest::READ,
                    smithay::reexports::calloop::Mode::Level,
                ),
                |_, display, state| {
                    // Safety: the display is never dropped while the source is alive.
                    unsafe {
                        display.get_mut().dispatch_clients(state)?;
                    }
                    Ok(PostAction::Continue)
                },
            )
            .map_err(|err| anyhow::anyhow!("failed to insert the display source: {err}"))?;
        handle
            .insert_source(jobs, |event, (), state| match event {
                Event::Msg(job) => {
                    job(state);
                    let _ = state.display_handle.flush_clients();
                }
                // Every handle is gone.
                Event::Closed => state.stop.stop(),
            })
            .map_err(|err| anyhow::anyhow!("failed to insert the job source: {err}"))?;
        // Without a real output nothing paces clients, so frames are driven by a timer.
        // Deadlines follow each other, not the end of the work, so the rate does not drift;
        // after a stall the timer resumes from now instead of catching up.
        handle
            .insert_source(Timer::immediate(), |deadline, (), state| {
                state.tick();
                TimeoutAction::ToInstant((deadline + FRAME_INTERVAL).max(Instant::now()))
            })
            .map_err(|err| anyhow::anyhow!("failed to insert the frame timer: {err}"))?;

        let fractional_scale_state = FractionalScaleManagerState::new::<Self>(&dh);
        let (renderer, gpu) = Renderer::new(
            config.gpu,
            &config.frame_layouts,
            config.texture_key.clone(),
        )?;
        let mut dmabuf_state = DmabufState::new();
        let mut render_node = None;
        if let Some(gpu) = gpu {
            // Clients allocate on the render node and only in formats the renderer takes.
            match DmabufFeedbackBuilder::new(gpu.node.dev_id(), gpu.formats).build() {
                Ok(feedback) => {
                    dmabuf_state.create_global_with_default_feedback::<Self>(&dh, &feedback);
                    render_node = Some(gpu.path);
                }
                Err(err) => warn!(%err, "clients cannot share GPU buffers"),
            }
        }

        let mut state = Self {
            start,
            display_handle: dh,
            stop: event_loop.get_signal(),
            space,
            popups: PopupManager::default(),
            output,
            renderer,
            render_node,
            dmabuf_state,
            key_table: KeyTable::default(),
            viewport: config.viewport.bounded(),
            viewports: HashMap::new(),
            expected: None,
            cursor_status: CursorImageStatus::default_named(),
            cursor_theme: Theme::new(config.cursor_theme.clone()),
            cursor_sprite: None,
            pointer_window: None,
            watched: HashMap::new(),
            windows_tx: watch::Sender::new(Vec::new()),
            cursor_tx: watch::Sender::new(Cursor::Named("default")),
            cursor_frames: watch::Sender::new(CursorFrame::default()),
            clipboard_tx: watch::Sender::new(None),
            clipboard_changes: Arc::default(),
            idle: handle.clone(),
            dropping: None,
            drop_held: false,
            live_drag: false,
            drag_motions: 0,
            drop_accepted: false,
            drop_action: DndAction::empty(),
            drop_seq: 0,
            next_window_id: 1,
            presented: 0,
            clock,
            compositor_state,
            xdg_shell_state,
            shm_state,
            seat_state,
            data_device_state,
            primary_selection_state,
            seat,
            _output_manager_state: output_manager_state,
            _cursor_shape_state: cursor_shape_state,
            _viewporter_state: viewporter_state,
            _fractional_scale_state: fractional_scale_state,
            _presentation_state: presentation_state,
            _decoration_state: decoration_state,
            text_input: TextInput::default(),
        };
        state.apply_output_mode();
        let keyboard = state.seat.get_keyboard().expect("seat has a keyboard");
        state.key_table = keyboard.with_xkb_state(&mut state, |context| {
            KeyTable::build(&context.xkb().lock().unwrap())
        });
        info!(socket = %config.socket.display(), "compositor running");
        Ok(state)
    }

    /// Reads what a client put on the clipboard, in the forms it is `taken` in, and tells
    /// it to whoever follows the clipboard.
    pub fn read_clipboard(&mut self, taken: Vec<(&'static str, String)>) {
        let mut pipes = Vec::new();
        for (kind, name) in taken {
            let Ok((read, write)) = std::io::pipe() else {
                return;
            };
            if request_data_device_client_selection(&self.seat, name, write.into()).is_ok() {
                pipes.push((kind, read));
            }
        }
        let change = self.clipboard_changes.fetch_add(1, Ordering::Relaxed) + 1;
        let changes = self.clipboard_changes.clone();
        let told = self.clipboard_tx.clone();
        // The client writes when it gets to it.
        std::thread::spawn(move || {
            let mut forms = Vec::new();
            let mut left = data::MOST;
            for (kind, read) in pipes {
                let mut content = Vec::new();
                let read = read.take(left as u64 + 1).read_to_end(&mut content);
                // A form that does not fit is left out, with those after it.
                if read.is_err() || content.len() > left {
                    break;
                }
                left -= content.len();
                forms.push(Form {
                    kind: kind.to_owned(),
                    data: content,
                });
            }
            if !forms.is_empty() && changes.load(Ordering::Relaxed) == change {
                told.send_replace(Some(forms.into()));
            }
        });
    }

    /// Puts content on the clipboard, for clients to paste.
    pub fn set_clipboard(&mut self, forms: Forms) {
        self.clipboard_changes.fetch_add(1, Ordering::Relaxed);
        let offered = data::offered(&forms);
        set_data_device_selection(&self.display_handle, &self.seat, offered, forms);
    }

    pub fn stop(&self) {
        self.stop.stop();
    }

    pub fn time_msec(&self) -> u32 {
        self.start.elapsed().as_millis() as u32
    }

    pub fn allocate_window_id(&mut self) -> WindowId {
        let id = WindowId(self.next_window_id);
        self.next_window_id += 1;
        id
    }

    pub fn window(&self, id: WindowId) -> Result<Window, Error> {
        self.space
            .elements()
            .find(|window| window_id(window) == Some(id))
            .cloned()
            .ok_or(Error::WindowNotFound(id))
    }

    pub fn window_for_surface(&self, surface: &WlSurface) -> Option<Window> {
        self.space
            .elements()
            .find(|window| window.toplevel().is_some_and(|t| t.wl_surface() == surface))
            .cloned()
    }

    /// The output is as large as the session's viewport: clients look at it for size hints
    /// only.
    fn apply_output_mode(&mut self) {
        let mode = Mode {
            size: (self.viewport.width as i32, self.viewport.height as i32).into(),
            refresh: REFRESH,
        };
        let previous = self.output.current_mode();
        self.output.change_current_state(
            Some(mode),
            Some(Transform::Normal),
            None,
            Some((0, 0).into()),
        );
        self.output.set_preferred(mode);
        if let Some(previous) = previous
            && previous != mode
        {
            self.output.delete_mode(previous);
        }
    }

    /// The viewport of a window, or of the one it is a dialog of.
    pub fn viewport_of(&self, window: &Window) -> Viewport {
        let mut window = window.clone();
        while let Some(parent) = window
            .toplevel()
            .and_then(|toplevel| toplevel.parent())
            .and_then(|parent| self.window_for_surface(&parent))
        {
            window = parent;
        }
        window_id(&window)
            .and_then(|id| self.viewports.get(&id).copied())
            .unwrap_or(self.viewport)
    }

    pub fn set_viewport(&mut self, id: WindowId, viewport: Viewport) {
        let Ok(window) = self.window(id) else {
            return;
        };
        if self.viewport_of(&window) == viewport {
            return;
        }
        self.viewports.insert(id, viewport);
        if let Some(toplevel) = window.toplevel() {
            self.fill_viewport(toplevel);
            configure_when_ready(toplevel);
        }
        // Its dialogs draw at its scale.
        let windows: Vec<Window> = self.space.elements().cloned().collect();
        for window in windows {
            self.tell_scale(&window);
        }
    }

    pub fn forget_viewport(&mut self, id: WindowId) {
        self.viewports.remove(&id);
    }

    /// Tells every surface of the window, its popups included, the scale to draw at.
    pub fn tell_scale(&self, window: &Window) {
        let scale = self.viewport_of(window).scale;
        let tell = |surface: &WlSurface, states: &SurfaceData| tell_scale(surface, states, scale);
        window.with_surfaces(tell);
        if let Some(toplevel) = window.toplevel() {
            for (popup, _) in PopupManager::popups_for_surface(toplevel.wl_surface()) {
                with_surface_tree_downward(
                    popup.wl_surface(),
                    (),
                    |_, _, ()| TraversalAction::DoChildren(()),
                    |surface, states, ()| tell(surface, states),
                    |_, _, ()| true,
                );
            }
        }
    }

    /// The scale a surface is to draw at: that of the window it belongs to.
    pub fn scale_for_surface(&self, surface: &WlSurface) -> f64 {
        let mut root = surface.clone();
        while let Some(parent) = get_parent(&root) {
            root = parent;
        }
        if let Some(PopupKind::Xdg(popup)) = self.popups.find_popup(&root)
            && let Ok(toplevel) = find_popup_root_surface(&PopupKind::Xdg(popup))
        {
            root = toplevel;
        }
        self.window_for_surface(&root)
            .map_or(self.viewport.scale, |window| {
                self.viewport_of(&window).scale
            })
    }

    /// Whether the window has the size its viewport gives it. A dialog keeps the size it
    /// asks for, which is the one it is given.
    fn sized(&self, window: &Window) -> bool {
        let Some(toplevel) = window.toplevel() else {
            return true;
        };
        if toplevel.parent().is_some() {
            return true;
        }
        let viewport = self.viewport_of(window);
        let size = window.geometry().size;
        i64::from(size.w) == i64::from(viewport.width)
            && i64::from(size.h) == i64::from(viewport.height)
    }

    /// Gives a window without a parent the whole viewport, as a fullscreen window: the
    /// browser then draws the page and nothing of its own around it, so the viewport is the
    /// page's. Dialogs keep the size they ask for.
    pub fn fill_viewport(&self, toplevel: &ToplevelSurface) {
        if toplevel.parent().is_some() {
            return;
        }
        let viewport = self
            .window_for_surface(toplevel.wl_surface())
            .map_or(self.viewport, |window| self.viewport_of(&window));
        let size = (viewport.width as i32, viewport.height as i32);
        toplevel.with_pending_state(|state| {
            state.size = Some(size.into());
            state.states.set(xdg_toplevel::State::Fullscreen);
        });
    }

    pub fn watch(
        &mut self,
        id: WindowId,
        read_back: bool,
    ) -> Result<(Frames, Option<Pixels>), Error> {
        let window = self.window(id)?;
        let watched = self.watched.entry(id).or_insert_with(Watched::new);
        let fresh = watched.frames.receiver_count() == 0;
        // Nobody watched for a while: what the channel holds is out of date.
        if fresh {
            watched.frame = None;
            watched.frames.send_replace(None);
        }
        let pixels = read_back.then(|| Pixels(watched.pixels.clone()));
        let needs_pixels = read_back
            && watched
                .frames
                .borrow()
                .as_ref()
                .is_none_or(|frame| frame.rgba.is_empty());
        if needs_pixels {
            watched.frame = None;
        }
        let mut frames = watched.frames.subscribe();
        if fresh || needs_pixels {
            let time = self.start.elapsed();
            let scale = self.viewport_of(&window).scale;
            let sized = self.sized(&window);
            self.render_watched(&window, id, scale, sized, time, true);
        } else if frames.borrow().is_some() {
            frames.mark_changed();
        }
        Ok((frames, pixels))
    }

    pub fn read_back(&mut self, id: WindowId) -> Result<Pixels, Error> {
        let window = self.window(id)?;
        let watched = self.watched.entry(id).or_insert_with(Watched::new);
        let pixels = Pixels(watched.pixels.clone());
        // Drawn anew, so the next frame is whole and comes without the window changing.
        watched.frame = None;
        if watched.frames.receiver_count() > 0 {
            let time = self.start.elapsed();
            let scale = self.viewport_of(&window).scale;
            let sized = self.sized(&window);
            self.render_watched(&window, id, scale, sized, time, true);
        }
        Ok(pixels)
    }

    pub fn publish(&mut self, id: WindowId) -> Result<Option<HostTextures>, Error> {
        if !self.renderer.publishes() {
            return Ok(None);
        }
        let window = self.window(id)?;
        let watched = self.watched.entry(id).or_insert_with(Watched::new);
        if let Some(source) = watched.source.upgrade() {
            return Ok(Some(HostTextures(source)));
        }
        let source = Arc::new(Source::new());
        watched.source = Arc::downgrade(&source);
        self.draw_again(&window, id);
        Ok(Some(HostTextures(source)))
    }

    pub fn republish(&mut self, id: WindowId, lost: HostTexture) {
        let latest = self
            .watched
            .get(&id)
            .and_then(|watched| watched.frame.as_ref()?.texture());
        if latest == Some(lost)
            && let Ok(window) = self.window(id)
        {
            self.draw_again(&window, id);
        }
    }

    /// Draws a window its watchers have as it is, for it to go elsewhere too. What changed
    /// is not counted: most of the time nothing did.
    fn draw_again(&mut self, window: &Window, id: WindowId) {
        let time = self.start.elapsed();
        let scale = self.viewport_of(window).scale;
        let sized = self.sized(window);
        if let Some(watched) = self.watched.get_mut(&id) {
            watched.frame = None;
        }
        self.render_watched(window, id, scale, sized, time, false);
    }

    fn render_watched(
        &mut self,
        window: &Window,
        id: WindowId,
        scale: f64,
        sized: bool,
        time: Duration,
        counted: bool,
    ) {
        let Some(watched) = self.watched.get_mut(&id) else {
            return;
        };
        if watched.frames.receiver_count() == 0 {
            return;
        }
        let source = watched.source.upgrade();
        let takers = Takers {
            shared: true,
            pixels: Arc::strong_count(&watched.pixels) > 1,
            host: source.as_deref(),
        };
        let rendered = WindowFrame::render(
            &mut watched.frame,
            &mut self.renderer,
            window,
            scale,
            takers,
        );
        match rendered {
            Ok(None) => {}
            Ok(Some(change)) => {
                if let Some(frame) = &watched.frame {
                    let (width, height) = frame.size();
                    let whole = u64::from(width) * u64::from(height);
                    // Viewers get a flicker like any change; it only does not count.
                    if counted && !watched.flicker.is(change, whole, Instant::now()) {
                        watched.changed += change.pixels;
                    }
                    watched.frames.send_replace(Some(Arc::new(Frame {
                        width,
                        height,
                        scale,
                        sized,
                        rgba: frame.pixels().to_vec(),
                        buffer: frame.shared(),
                        texture: frame.texture(),
                        time,
                        changed: watched.changed,
                    })));
                }
            }
            Err(err) => warn!(id = id.0, %err, "failed to render a window"),
        }
    }

    pub fn screenshot(&mut self, id: WindowId) -> Result<Frame, Error> {
        let window = self.window(id)?;
        let mut frame = None;
        let scale = self.viewport_of(&window).scale;
        let takers = Takers {
            shared: false,
            pixels: true,
            host: None,
        };
        WindowFrame::render(&mut frame, &mut self.renderer, &window, scale, takers)?;
        let frame = frame.ok_or(Error::NoContent(id))?;
        let (width, height) = frame.size();
        Ok(Frame {
            width,
            height,
            scale,
            sized: self.sized(&window),
            rgba: frame.pixels().to_vec(),
            buffer: None,
            texture: None,
            time: self.start.elapsed(),
            changed: 0,
        })
    }

    /// One frame of every window: tells the windows to draw their next, reports their last
    /// as presented, and hands the watched ones that changed to their watchers.
    fn tick(&mut self) {
        let time = self.start.elapsed();
        let windows: Vec<(Window, WindowId)> = self
            .space
            .elements()
            .filter_map(|window| Some((window.clone(), window_id(window)?)))
            .collect();

        // Clients such as Chromium pace themselves by presentation feedback rather than
        // frame callbacks, and assume 60 Hz without it.
        self.presented += 1;
        let now = self.clock.now();
        for (window, _) in &windows {
            let output = &self.output;
            window.send_frame(output, time, Some(FRAME_INTERVAL), |_, _| {
                Some(output.clone())
            });
            let mut feedback = OutputPresentationFeedback::new(output);
            window.take_presentation_feedback(
                &mut feedback,
                |_, _| Some(output.clone()),
                |_, _| wp_presentation_feedback::Kind::empty(),
            );
            feedback.presented(
                now,
                Refresh::Fixed(FRAME_INTERVAL),
                self.presented,
                wp_presentation_feedback::Kind::Vsync,
            );
        }

        self.watched
            .retain(|id, _| windows.iter().any(|(_, window)| window == id));
        if self.cursor_frames.receiver_count() > 0 {
            let pointer = windows
                .iter()
                .find(|(_, id)| Some(*id) == self.pointer_window)
                .and_then(|(window, id)| self.sample_cursor(window, *id));
            self.cursor_frames.send_if_modified(|previous| {
                if previous.pointer == pointer {
                    return false;
                }
                *previous = CursorFrame { time, pointer };
                true
            });
        } else {
            self.cursor_frames
                .send_if_modified(|previous| previous.pointer.take().is_some());
        }
        let scales: HashMap<WindowId, (f64, bool)> = windows
            .iter()
            .map(|(window, id)| (*id, (self.viewport_of(window).scale, self.sized(window))))
            .collect();
        for (window, id) in &windows {
            let (scale, sized) = scales[id];
            self.render_watched(window, *id, scale, sized, time, true);
        }

        self.announce_windows();
        self.popups.cleanup();
        self.space.refresh();
        let _ = self.display_handle.flush_clients();
    }

    fn announce_windows(&mut self) {
        let windows: Vec<WindowInfo> = self
            .space
            .elements()
            .filter_map(|window| self.window_info(window))
            .filter(|info| info.width > 0 && info.height > 0)
            .collect();
        self.windows_tx.send_if_modified(|announced| {
            let changed = *announced != windows;
            if changed {
                *announced = windows;
            }
            changed
        });
    }

    fn window_info(&self, window: &Window) -> Option<WindowInfo> {
        let id = window_id(window)?;
        let toplevel = window.toplevel()?;
        let (title, app_id) = with_states(toplevel.wl_surface(), |states| {
            let data = states
                .data_map
                .get::<XdgToplevelSurfaceData>()?
                .lock()
                .ok()?;
            Some((data.title.clone(), data.app_id.clone()))
        })?;
        let parent = toplevel
            .parent()
            .and_then(|parent| self.window_for_surface(&parent))
            .and_then(|parent| window_id(&parent));
        let geometry = window.geometry();
        Some(WindowInfo {
            id,
            parent,
            tag: window.user_data().get::<Tag>().map(|tag| tag.0.clone()),
            title: title.unwrap_or_default(),
            app_id: app_id.unwrap_or_default(),
            width: geometry.size.w.max(0).unsigned_abs(),
            height: geometry.size.h.max(0).unsigned_abs(),
            scale: self.viewport_of(window).scale,
        })
    }

    pub fn set_cursor(&mut self, status: CursorImageStatus) {
        self.cursor_status = status;
        self.cursor_sprite = None;
        self.announce_cursor();
    }

    pub fn cursor_committed(&mut self, surface: &WlSurface) {
        if matches!(&self.cursor_status, CursorImageStatus::Surface(cursor) if cursor == surface) {
            self.cursor_sprite = None;
        }
    }

    fn sample_cursor(&mut self, window: &Window, id: WindowId) -> Option<PositionedCursor> {
        let scale = self.viewport_of(window).scale;
        if self
            .cursor_sprite
            .as_ref()
            .is_none_or(|(before, _)| *before != scale)
        {
            let sprite =
                match self
                    .cursor_theme
                    .image(&mut self.renderer, &self.cursor_status, scale)
                {
                    Ok(sprite) => sprite,
                    Err(err) => {
                        warn!(%err, "could not capture the cursor");
                        None
                    }
                };
            self.cursor_sprite = Some((scale, sprite));
        }
        let sprite = self.cursor_sprite.as_ref()?.1.clone()?;
        let pointer = self.seat.get_pointer().expect("seat has a pointer");
        let position = pointer.current_location() - crate::render::frame_rect(window).loc.to_f64();
        let pixels = position.to_physical_precise_round(scale);
        Some(PositionedCursor {
            window: id,
            x: pixels.x,
            y: pixels.y,
            sprite,
        })
    }

    fn announce_cursor(&mut self) {
        let cursor = match &self.cursor_status {
            CursorImageStatus::Hidden => Cursor::Hidden,
            CursorImageStatus::Named(icon) => Cursor::Named(icon.name()),
            // A cursor the client draws itself, such as a page's own image.
            CursorImageStatus::Surface(_) => Cursor::Named("default"),
        };
        self.cursor_tx.send_if_modified(|announced| {
            let changed = *announced != cursor;
            if changed {
                *announced = cursor;
            }
            changed
        });
    }
}

/// What a window was expected as when it opened.
pub struct Tag(pub String);

/// Marks a window that has had content, and with it the keyboard, once.
pub struct Shown;

pub fn window_id(window: &Window) -> Option<WindowId> {
    window.user_data().get::<WindowId>().copied()
}

#[derive(Default)]
pub struct ClientState {
    pub compositor_state: CompositorClientState,
}

impl ClientData for ClientState {
    fn initialized(&self, _client_id: backend::ClientId) {}
    fn disconnected(&self, _client_id: backend::ClientId, _reason: DisconnectReason) {}
}

/// Tells a surface the scale to draw at: as a fraction where the client takes one, and as
/// the next whole number, which it then draws down from.
pub fn tell_scale(surface: &WlSurface, states: &SurfaceData, scale: f64) {
    send_surface_state(surface, states, scale.ceil() as i32, Transform::Normal);
    with_fractional_scale(states, |fractional| fractional.set_preferred_scale(scale));
}

/// Sends a toplevel its pending state, unless it has yet to acknowledge the last configure;
/// the acknowledgement sends it then (see `XdgShellHandler::ack_configure`). A client slower
/// than the changes thus gets the latest size instead of working through every one in between.
pub fn configure_when_ready(toplevel: &ToplevelSurface) {
    let waiting = with_states(toplevel.wl_surface(), |states| {
        states
            .data_map
            .get::<XdgToplevelSurfaceData>()
            .and_then(|data| {
                data.lock()
                    .ok()
                    .map(|data| !data.pending_configures().is_empty())
            })
            .unwrap_or(false)
    });
    if !waiting {
        toplevel.send_pending_configure();
    }
}
