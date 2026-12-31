//! LiveKit's libwebrtc as a library of its own, which gives nothing but what `abi.rs` says.
//!
//! It is not linked into the app. It has BoringSSL within and a standard library of C++ of
//! its own on Linux, and the renderer has OpenSSL and the system's: in one program each
//! would be taken for the other.

#[path = "../../abi.rs"]
mod abi;
mod frames;
mod peers;

use std::sync::OnceLock;

use abi::{Api, Events};

static EVENTS: OnceLock<Events> = OnceLock::new();

fn events() -> &'static Events {
    EVENTS.get().expect("set as the library starts")
}

#[no_mangle]
pub extern "C" fn aperture_webrtc(events: Events) -> Api {
    let _ = EVENTS.set(events);
    Api {
        open: peers::open,
        receive: peers::receive,
        open_channel: peers::open_channel,
        send: peers::send,
        offer: peers::offer,
        set_local: peers::set_local,
        set_remote: peers::set_remote,
        set_enabled: peers::set_enabled,
        close: peers::close,
    }
}
