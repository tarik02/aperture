// What the app and the library with WebRTC in it say to each other, compiled into both. All
// of it is plain C: they are built apart, by other compilers and with other libraries of C++.

use std::ffi::c_void;

/// The one symbol the library has.
#[allow(dead_code)]
pub const SYMBOL: &[u8] = b"aperture_webrtc";

/// Takes where events go, and gives the functions. It is called once.
pub type Start = unsafe extern "C" fn(events: Events) -> Api;

/// Text that is there for as long as the call it comes with.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Text {
    data: *const u8,
    length: usize,
}

impl Text {
    pub fn of(text: &str) -> Self {
        Self {
            data: text.as_ptr(),
            length: text.len(),
        }
    }

    /// # Safety
    ///
    /// Within the call the text came with.
    pub unsafe fn read(self) -> String {
        let bytes = unsafe { std::slice::from_raw_parts(self.data, self.length) };
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// A frame of a video track, for as long as the call it comes with.
#[repr(C)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    /// The `CVPixelBuffer` the system's decoder left on the GPU; null where there is none.
    pub pixel_buffer: *mut c_void,
    pub source: *const c_void,
    /// Writes the pixels of `source`, blue first, four bytes each and no gaps between rows.
    pub fill: unsafe extern "C" fn(source: *const c_void, pixels: *mut u8),
}

/// Called from any thread. Connections, channels and calls go by the numbers they were given.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Events {
    pub state: extern "C" fn(peer: i32, state: Text),
    pub track: extern "C" fn(peer: i32, id: Text, kind: Text),
    pub channel: extern "C" fn(peer: i32, channel: i32, state: Text),
    /// Another frame of a track; null once there are no more.
    pub frame: extern "C" fn(track: Text, frame: *const Frame),
    /// A call is done: with what it was to give, or with why it was not.
    pub done: extern "C" fn(call: u64, worked: bool, said: Text),
}

/// Those that give a `bool` say whether it was done.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Api {
    pub open: unsafe extern "C" fn(peer: i32) -> bool,
    pub receive: unsafe extern "C" fn(peer: i32, video: bool) -> bool,
    /// Without a limit to what is sent again where `max_retransmits` is less than none.
    pub open_channel: unsafe extern "C" fn(
        peer: i32,
        channel: i32,
        label: Text,
        ordered: bool,
        max_retransmits: i32,
    ) -> bool,
    pub send: unsafe extern "C" fn(peer: i32, channel: i32, data: *const u8, length: usize),
    pub offer: unsafe extern "C" fn(peer: i32, call: u64),
    pub set_local: unsafe extern "C" fn(peer: i32, call: u64, kind: Text, sdp: Text),
    pub set_remote: unsafe extern "C" fn(peer: i32, call: u64, kind: Text, sdp: Text),
    pub set_enabled: unsafe extern "C" fn(peer: i32, track: Text, enabled: bool),
    pub close: unsafe extern "C" fn(peer: i32),
}
