//! The library with WebRTC in it, which is loaded as the first connection is opened. It is
//! not linked: what is within it and what is within the renderer do not go into one program.

use std::{path::PathBuf, sync::OnceLock};

use libloading::Library;

use crate::{
    abi::{Api, Events, Start, SYMBOL},
    frames, peers,
};

const NAME: &str = if cfg!(target_os = "macos") {
    "libaperture_webrtc.dylib"
} else if cfg!(windows) {
    "aperture_webrtc.dll"
} else {
    "libaperture_webrtc.so"
};

/// Where the library may be: beside the program as it is built, and where the packages of
/// each system have libraries.
fn places() -> Vec<PathBuf> {
    let Ok(program) = std::env::current_exe().and_then(|program| program.canonicalize()) else {
        return Vec::new();
    };
    let Some(folder) = program.parent() else {
        return Vec::new();
    };
    // A package for Debian has an app's libraries below the name of its program.
    let app = program.file_stem().unwrap_or_default();
    vec![
        folder.join(NAME),
        folder.join("../Frameworks").join(NAME),
        folder.join("../lib").join(app).join(NAME),
        folder.join("../lib").join(NAME),
    ]
}

pub fn api() -> Result<Api, String> {
    static LOADED: OnceLock<Result<Api, String>> = OnceLock::new();
    LOADED.get_or_init(load).clone()
}

fn load() -> Result<Api, String> {
    let places = places();
    let found = places.iter().find(|place| place.exists());
    let Some(found) = found else {
        return Err(format!("{NAME} is not beside the app: {places:?}"));
    };
    // Safety: it is the library this was built with, which does nothing as it is loaded.
    let library = unsafe { Library::new(found) }.map_err(|err| err.to_string())?;
    // Safety: the symbol is of that type on both sides, by `abi.rs`.
    let start = unsafe { library.get::<Start>(SYMBOL) }.map_err(|err| err.to_string())?;
    // Safety: once, as it asks for.
    let api = unsafe {
        start(Events {
            state: peers::on_state,
            track: peers::on_track,
            channel: peers::on_channel,
            frame: frames::on_frame,
            done: peers::on_done,
        })
    };
    // Its threads are there until the app ends, and so is it.
    std::mem::forget(library);
    Ok(api)
}
