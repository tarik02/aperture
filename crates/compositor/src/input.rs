use smithay::{
    backend::input::{Axis, AxisSource, ButtonState, KeyState, TouchSlot},
    desktop::{Window, WindowSurfaceType},
    input::{
        keyboard::{FilterResult, KeyboardHandle, Keycode, Keysym, xkb},
        pointer::{
            AxisFrame, ButtonEvent, GrabStartData as PointerGrabStartData, MotionEvent,
            PointerHandle,
        },
        touch::{
            DownEvent as TouchDownEvent, MotionEvent as TouchMotionEvent, TouchHandle, UpEvent,
        },
    },
    reexports::{
        calloop::timer::{TimeoutAction, Timer},
        wayland_server::protocol::wl_data_device_manager::DndAction,
    },
    utils::{Logical, Point, SERIAL_COUNTER},
    wayland::selection::data_device::{SourceMetadata, start_dnd},
};

use crate::{
    Button, Input, TouchPhase, WindowId, data,
    keymap::KeyPosition,
    render::frame_rect,
    state::{State, window_id},
};

/// Wheel distance of one notch, matching libinput's convention.
const SCROLL_STEP: f64 = 15.0;

/// Linux evdev codes are offset by 8 in XKB.
const EVDEV_XKB_OFFSET: u32 = 8;

/// How long after entering a window a dragged item moves over it, so pages that mount a
/// drop zone on `dragenter` and accept on `dragover` receive both.
const DROP_MOTION_AFTER: std::time::Duration = std::time::Duration::from_millis(50);

/// Interval between synthetic drag motions while waiting for the window to accept the drop.
const DROP_STEP: std::time::Duration = std::time::Duration::from_millis(60);

/// Minimum follow-up motions delivered before dropping: pages like Discord reveal their
/// drop overlay on `dragover` (motion 1), which turns the next motion into `dragenter` on
/// that overlay (motion 2), so the overlay only receives `dragover` on motions 3–4.
const DROP_MIN_MOTIONS: u32 = 4;

/// Maximum number of `DROP_STEP` pulses (~1.5 s) before releasing a drop the window never accepted.
const DROP_MAX_STEPS: u32 = 25;

fn button_code(button: Button) -> u32 {
    match button {
        Button::Left => 0x110,
        Button::Right => 0x111,
        Button::Middle => 0x112,
        Button::Forward => 0x115,
        Button::Back => 0x116,
    }
}

impl State {
    /// Input to a window that is gone by now is dropped.
    pub fn input(&mut self, input: Input) {
        match input {
            Input::PointerMotion { window, x, y } => {
                if self.drop_held {
                    return;
                }
                if let Ok(window) = self.window(window) {
                    self.pointer_motion(&window, (x, y).into());
                }
            }
            Input::PointerButton {
                window,
                x,
                y,
                button,
                pressed,
            } => {
                if self.drop_held {
                    return;
                }
                let Ok(window) = self.window(window) else {
                    return;
                };
                self.pointer_motion(&window, (x, y).into());
                // The button goes first so that an open popup grab can be dismissed before
                // focusing.
                let state = if pressed {
                    ButtonState::Pressed
                } else {
                    ButtonState::Released
                };
                let pointer = self.pointer();
                pointer.button(
                    self,
                    &ButtonEvent {
                        button: button_code(button),
                        state,
                        serial: SERIAL_COUNTER.next_serial(),
                        time: self.time_msec(),
                    },
                );
                pointer.frame(self);
                if pressed {
                    self.focus_window(&window);
                }
            }
            Input::PointerScroll {
                window,
                x,
                y,
                dx,
                dy,
            } => {
                if self.drop_held {
                    return;
                }
                let Ok(window) = self.window(window) else {
                    return;
                };
                self.pointer_motion(&window, (x, y).into());
                let mut frame = AxisFrame::new(self.time_msec()).source(AxisSource::Wheel);
                for (axis, notches) in [(Axis::Horizontal, dx), (Axis::Vertical, dy)] {
                    if notches != 0.0 {
                        frame = frame
                            .value(axis, notches * SCROLL_STEP)
                            .v120(axis, (notches * 120.0) as i32);
                    }
                }
                let pointer = self.pointer();
                pointer.axis(self, frame);
                pointer.frame(self);
            }
            Input::Drop {
                window,
                x,
                y,
                content,
            } => {
                let Ok(window) = self.window(window) else {
                    return;
                };
                if self.live_drag {
                    self.cancel_drag();
                } else if self.drop_held {
                    // One one-shot drop is already in flight.
                    return;
                }
                let at: Point<f64, Logical> = (x, y).into();
                self.start_drag(&window, at, content, false);
                self.schedule_drop(&window, at, 0);
            }
            Input::DragEnter {
                window,
                x,
                y,
                content,
            } => {
                let Ok(window) = self.window(window) else {
                    return;
                };
                if self.drop_held {
                    self.cancel_drag();
                }
                self.start_drag(&window, (x, y).into(), content, true);
            }
            Input::DragMove { window, x, y } => {
                if !self.live_drag || !self.drop_held {
                    return;
                }
                let Ok(window) = self.window(window) else {
                    return;
                };
                self.drag_motions = self.drag_motions.saturating_add(1);
                self.pointer_motion(&window, (x, y).into());
            }
            Input::DragLeave => {
                if self.live_drag {
                    self.cancel_drag();
                }
            }
            Input::DragDrop { window, x, y } => {
                if !self.live_drag || !self.drop_held {
                    return;
                }
                self.live_drag = false;
                let Ok(window) = self.window(window) else {
                    self.cancel_drag();
                    return;
                };
                let at: Point<f64, Logical> = (x, y).into();
                self.pointer_motion(&window, at);
                self.drag_motions = self.drag_motions.saturating_add(1);
                if self.drag_motions >= DROP_MIN_MOTIONS
                    && self.drop_accepted
                    && !self.drop_action.is_empty()
                {
                    self.drop_dragged();
                } else {
                    let initial = self.drag_motions.min(DROP_MIN_MOTIONS.saturating_sub(1));
                    self.schedule_drop(&window, at, initial);
                }
            }
            Input::PointerLeave => {
                if self.drop_held {
                    return;
                }
                self.pointer_window = None;
                let pointer = self.pointer();
                let location = pointer.current_location();
                pointer.motion(
                    self,
                    None,
                    &MotionEvent {
                        location,
                        serial: SERIAL_COUNTER.next_serial(),
                        time: self.time_msec(),
                    },
                );
                pointer.frame(self);
            }
            Input::Touch {
                window,
                id,
                phase,
                x,
                y,
            } => self.touch_input(window, id, phase, (x, y).into()),
            Input::Key {
                window,
                code,
                pressed,
            } => {
                // A key comes up wherever the keyboard is by then: the window it went down
                // in may be gone, as after Control and W, and it would stay down otherwise.
                let keycode = Keycode::new(code + EVDEV_XKB_OFFSET);
                let state = if pressed {
                    let Ok(window) = self.window(window) else {
                        return;
                    };
                    self.focus_window(&window);
                    // A key held down comes again and again where the system repeats it, as
                    // Windows does Control and Shift too. XKB counts each press of a
                    // modifier, and the one release would leave it down for good; the
                    // window repeats a held key itself.
                    if self.keyboard().pressed_keys().contains(&keycode) {
                        return;
                    }
                    KeyState::Pressed
                } else {
                    KeyState::Released
                };
                self.send_key(keycode, state);
            }
            Input::Text {
                window,
                text,
                composing,
            } => {
                let Ok(window) = self.window(window) else {
                    return;
                };
                self.focus_window(&window);
                if composing {
                    self.text_input.enter(&text, true);
                    return;
                }
                // A line break or a tab is a key to a field, not text.
                for part in text.split_inclusive(['\n', '\t']) {
                    let key = part
                        .chars()
                        .next_back()
                        .filter(|c| matches!(c, '\n' | '\t'));
                    let written = part.strip_suffix(['\n', '\t']).unwrap_or(part);
                    if !written.is_empty() && !self.text_input.enter(written, false) {
                        self.type_text(written);
                    }
                    if let Some(key) = key {
                        self.type_text(key.encode_utf8(&mut [0; 4]));
                    }
                }
                // Nothing to write ends what was being composed.
                if text.is_empty() {
                    self.text_input.enter("", false);
                }
            }
        }
    }

    fn start_drag(
        &mut self,
        window: &Window,
        at: Point<f64, Logical>,
        content: crate::Forms,
        live: bool,
    ) {
        self.focus_window(window);
        let pointer = self.pointer();
        let start = PointerGrabStartData {
            focus: None,
            button: button_code(Button::Left),
            location: pointer.current_location(),
        };
        let source = SourceMetadata {
            mime_types: data::offered(&content),
            dnd_action: DndAction::Copy | DndAction::Move,
        };
        self.dropping = Some(content);
        self.drop_held = true;
        self.live_drag = live;
        self.drag_motions = 0;
        self.drop_accepted = true;
        self.drop_action = DndAction::empty();
        self.drop_seq = self.drop_seq.wrapping_add(1);
        let display = self.display_handle.clone();
        let seat = self.seat.clone();
        let serial = SERIAL_COUNTER.next_serial();
        start_dnd(&display, &seat, self, serial, Some(start), None, source);
        self.pointer_motion(window, at);
    }

    fn schedule_drop(&mut self, window: &Window, at: Point<f64, Logical>, initial_steps: u32) {
        let seq = self.drop_seq;
        let target = window_id(window);
        // Distinct coordinate for follow-up motions so Chromium does not coalesce them
        // before overlays mounted on `dragenter` receive `dragover`.
        let nudged: Point<f64, Logical> = {
            let width = f64::from(self.viewport_of(window).width);
            let dx = if at.x + 1.0 < width { 1.0 } else { -1.0 };
            ((at.x + dx).max(0.0), at.y).into()
        };
        let mut step = initial_steps;
        let mut at_nudged = false;
        let pulse = Timer::from_duration(DROP_MOTION_AFTER);
        let _ = self.idle.insert_source(pulse, move |_, (), state| {
            if state.drop_seq != seq || !state.drop_held {
                return TimeoutAction::Drop;
            }
            let Some(window) = target.and_then(|id| state.window(id).ok()) else {
                state.drop_dragged();
                let _ = state.display_handle.flush_clients();
                return TimeoutAction::Drop;
            };
            if step < DROP_MIN_MOTIONS {
                step += 1;
                let next = if at_nudged { at } else { nudged };
                at_nudged = !at_nudged;
                state.pointer_motion(&window, next);
                let _ = state.display_handle.flush_clients();
                return TimeoutAction::ToDuration(DROP_STEP);
            }
            let accepted = state.drop_accepted && !state.drop_action.is_empty();
            if accepted || step >= DROP_MAX_STEPS {
                if at_nudged {
                    state.pointer_motion(&window, at);
                }
                state.drop_dragged();
                let _ = state.display_handle.flush_clients();
                return TimeoutAction::Drop;
            }
            step += 1;
            let next = if at_nudged { at } else { nudged };
            at_nudged = !at_nudged;
            state.pointer_motion(&window, next);
            let _ = state.display_handle.flush_clients();
            TimeoutAction::ToDuration(DROP_STEP)
        });
    }

    /// Cancels an active drag grab without sending `wl_data_device.drop`.
    pub fn cancel_drag(&mut self) {
        if !self.drop_held {
            return;
        }
        self.drop_seq = self.drop_seq.wrapping_add(1);
        self.live_drag = false;
        self.drag_motions = 0;
        // Moving focus to `None` tells `ServerDnDGrab` to send `wl_data_device.leave` and
        // deactivate the offer so releasing the button cancels instead of dropping.
        self.pointer_window = None;
        let pointer = self.pointer();
        let location = pointer.current_location();
        pointer.motion(
            self,
            None,
            &MotionEvent {
                location,
                serial: SERIAL_COUNTER.next_serial(),
                time: self.time_msec(),
            },
        );
        pointer.frame(self);
        self.drop_dragged();
        self.dropping = None;
        self.drop_accepted = false;
        self.drop_action = DndAction::empty();
    }

    /// Lets go of what is dragged with [`Input::Drop`] or [`Input::DragEnter`], if it still is.
    pub fn drop_dragged(&mut self) {
        if !std::mem::take(&mut self.drop_held) {
            return;
        }
        self.live_drag = false;
        self.drag_motions = 0;
        let pointer = self.pointer();
        pointer.button(
            self,
            &ButtonEvent {
                button: button_code(Button::Left),
                state: ButtonState::Released,
                serial: SERIAL_COUNTER.next_serial(),
                time: self.time_msec(),
            },
        );
        pointer.frame(self);
    }

    pub fn focus_window(&mut self, window: &Window) {
        let Some(surface) = window.toplevel().map(|t| t.wl_surface().clone()) else {
            return;
        };
        let keyboard = self.keyboard();
        // An open popup grab owns the keyboard focus until it is dismissed.
        if keyboard.is_grabbed() || keyboard.current_focus().as_ref() == Some(&surface) {
            return;
        }
        self.space.raise_element(window, true);
        for window in self.space.elements() {
            if let Some(toplevel) = window.toplevel() {
                toplevel.send_pending_configure();
            }
        }
        keyboard.set_focus(self, Some(surface), SERIAL_COUNTER.next_serial());
    }

    fn pointer(&self) -> PointerHandle<Self> {
        self.seat.get_pointer().expect("seat has a pointer")
    }

    fn keyboard(&self) -> KeyboardHandle<Self> {
        self.seat.get_keyboard().expect("seat has a keyboard")
    }

    fn pointer_motion(&mut self, window: &Window, point: Point<f64, Logical>) {
        self.pointer_window = window_id(window);
        let location = point + frame_rect(window).loc.to_f64();
        let under = window
            .surface_under(location, WindowSurfaceType::ALL)
            .map(|(surface, origin)| (surface, origin.to_f64()));
        let pointer = self.pointer();
        pointer.motion(
            self,
            under,
            &MotionEvent {
                location,
                serial: SERIAL_COUNTER.next_serial(),
                time: self.time_msec(),
            },
        );
        pointer.frame(self);
    }

    fn touch_input(
        &mut self,
        window: WindowId,
        id: u32,
        phase: TouchPhase,
        point: Point<f64, Logical>,
    ) {
        let touch = self.touch();
        let slot = TouchSlot::from(Some(id));
        let time = self.time_msec();
        match phase {
            TouchPhase::Down | TouchPhase::Move => {
                let Ok(window) = self.window(window) else {
                    return;
                };
                let location = point + frame_rect(&window).loc.to_f64();
                let under = window
                    .surface_under(location, WindowSurfaceType::ALL)
                    .map(|(surface, origin)| (surface, origin.to_f64()));
                if phase == TouchPhase::Down {
                    let serial = SERIAL_COUNTER.next_serial();
                    touch.down(
                        self,
                        under,
                        &TouchDownEvent {
                            slot,
                            location,
                            serial,
                            time,
                        },
                    );
                    self.focus_window(&window);
                } else {
                    touch.motion(
                        self,
                        under,
                        &TouchMotionEvent {
                            slot,
                            location,
                            time,
                        },
                    );
                }
            }
            TouchPhase::Up => {
                let serial = SERIAL_COUNTER.next_serial();
                touch.up(self, &UpEvent { slot, serial, time });
            }
            TouchPhase::Cancel => {
                touch.cancel(self);
                return;
            }
        }
        touch.frame(self);
    }

    fn touch(&self) -> TouchHandle<Self> {
        self.seat.get_touch().expect("seat has a touchscreen")
    }

    /// Types text key by key. Characters no key of the keymap produces are left out.
    fn type_text(&mut self, text: &str) {
        let positions: Vec<KeyPosition> = text
            .chars()
            .filter_map(|c| self.key_table.find(char_keysym(c)))
            .collect();
        for position in positions {
            self.tap(position);
        }
    }

    fn tap(&mut self, key: KeyPosition) {
        self.keyboard().with_xkb_state(self, |mut context| {
            let active = context.xkb().lock().unwrap().active_layout();
            if active != key.layout {
                context.set_layout(key.layout);
            }
        });
        // A Shift that is down already is left alone: let go of here, it would be up to
        // the keyboard and down to XKB, and the next press of it, as one repeated is,
        // would leave it down for good.
        let pressed = self.keyboard().pressed_keys();
        let shift = key
            .shift
            .then(|| self.key_table.find(Keysym::Shift_L))
            .flatten()
            .filter(|shift| !pressed.contains(&shift.keycode));
        if let Some(shift) = shift {
            self.send_key(shift.keycode, KeyState::Pressed);
        }
        self.send_key(key.keycode, KeyState::Pressed);
        self.send_key(key.keycode, KeyState::Released);
        if let Some(shift) = shift {
            self.send_key(shift.keycode, KeyState::Released);
        }
    }

    fn send_key(&mut self, keycode: Keycode, state: KeyState) {
        self.keyboard().input::<(), _>(
            self,
            keycode,
            state,
            SERIAL_COUNTER.next_serial(),
            self.time_msec(),
            |_, _, _| FilterResult::Forward,
        );
    }
}

fn char_keysym(c: char) -> Keysym {
    match c {
        '\n' => Keysym::Return,
        '\t' => Keysym::Tab,
        _ => xkb::utf32_to_keysym(c as u32),
    }
}
