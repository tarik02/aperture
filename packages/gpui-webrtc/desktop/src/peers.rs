//! The connections JavaScript opens, by the numbers it gives them.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock, Mutex,
    },
};

use futures::channel::oneshot;
use rn_gpui_module::{ArrayBuffer, ModuleError};

use crate::{
    abi::{Api, Text},
    library, ChannelChange, NativeGpuiWebrtcEvents, NativeGpuiWebrtcSpec, StateChange,
    TrackArrival,
};

/// Where events go: to the module there is now, as one that is loaded again is another.
static EVENTS: Mutex<Option<NativeGpuiWebrtcEvents>> = Mutex::new(None);

fn tell(what: impl FnOnce(&NativeGpuiWebrtcEvents)) {
    if let Some(events) = &*EVENTS.lock().expect("not poisoned") {
        what(events);
    }
}

pub extern "C" fn on_state(peer: i32, state: Text) {
    // Safety: within the call, here and below.
    let state = unsafe { state.read() };
    tell(|events| events.on_state(StateChange { peer, state }));
}

pub extern "C" fn on_track(peer: i32, id: Text, kind: Text) {
    let (id, kind) = unsafe { (id.read(), kind.read()) };
    tell(|events| events.on_track(TrackArrival { peer, id, kind }));
}

pub extern "C" fn on_channel(peer: i32, channel: i32, state: Text) {
    let state = unsafe { state.read() };
    tell(|events| {
        events.on_channel(ChannelChange {
            peer,
            channel,
            state,
        });
    });
}

type Answer = Result<String, String>;

/// The calls that are not done yet, by their numbers.
static CALLS: LazyLock<Mutex<HashMap<u64, oneshot::Sender<Answer>>>> =
    LazyLock::new(Mutex::default);

pub extern "C" fn on_done(call: u64, worked: bool, said: Text) {
    let said = unsafe { said.read() };
    let waiting = CALLS.lock().expect("not poisoned").remove(&call);
    if let Some(waiting) = waiting {
        // Nobody may wait any more.
        let _ = waiting.send(if worked { Ok(said) } else { Err(said) });
    }
}

fn api() -> Result<Api, ModuleError> {
    library::api().map_err(ModuleError::new)
}

/// Makes a call and waits until it is done.
async fn call(make: impl FnOnce(Api, u64)) -> Result<String, ModuleError> {
    static NUMBERS: AtomicU64 = AtomicU64::new(0);
    let api = api()?;
    let number = NUMBERS.fetch_add(1, Ordering::Relaxed);
    let (done, answer) = oneshot::channel();
    CALLS.lock().expect("not poisoned").insert(number, done);
    make(api, number);
    answer
        .await
        .map_err(|_| ModuleError::new("nobody answered"))?
        .map_err(ModuleError::new)
}

fn done(worked: bool, or: &str) -> Result<bool, ModuleError> {
    if worked {
        Ok(true)
    } else {
        Err(ModuleError::new(or))
    }
}

pub struct Peers;

// The calls below hand over numbers, and texts and bytes that are there until each returns,
// which is all that `abi.rs` asks for.
impl NativeGpuiWebrtcSpec for Peers {
    fn new(events: NativeGpuiWebrtcEvents) -> Self {
        *EVENTS.lock().expect("not poisoned") = Some(events);
        Self
    }

    fn open(&self, peer: i32) -> Result<bool, ModuleError> {
        done(unsafe { (api()?.open)(peer) }, "no connection was made")
    }

    fn receive(&self, peer: i32, kind: String) -> Result<bool, ModuleError> {
        let received = unsafe { (api()?.receive)(peer, kind == "video") };
        done(received, "the track was not added")
    }

    fn open_channel(
        &self,
        peer: i32,
        channel: i32,
        label: String,
        ordered: bool,
        max_retransmits: Option<i32>,
    ) -> Result<bool, ModuleError> {
        let most = max_retransmits.unwrap_or(-1);
        let opened =
            unsafe { (api()?.open_channel)(peer, channel, Text::of(&label), ordered, most) };
        done(opened, "the channel was not made")
    }

    fn send(&self, peer: i32, channel: i32, data: ArrayBuffer) {
        if let Ok(api) = api() {
            unsafe { (api.send)(peer, channel, data.as_ptr(), data.len()) };
        }
    }

    async fn offer(&self, peer: i32) -> Result<String, ModuleError> {
        call(|api, number| unsafe { (api.offer)(peer, number) }).await
    }

    async fn set_local(&self, peer: i32, r#type: String, sdp: String) -> Result<(), ModuleError> {
        call(|api, number| unsafe {
            (api.set_local)(peer, number, Text::of(&r#type), Text::of(&sdp));
        })
        .await
        .map(drop)
    }

    async fn set_remote(&self, peer: i32, r#type: String, sdp: String) -> Result<(), ModuleError> {
        call(|api, number| unsafe {
            (api.set_remote)(peer, number, Text::of(&r#type), Text::of(&sdp));
        })
        .await
        .map(drop)
    }

    fn set_enabled(&self, peer: i32, track: String, enabled: bool) {
        if let Ok(api) = api() {
            unsafe { (api.set_enabled)(peer, Text::of(&track), enabled) };
        }
    }

    fn close(&self, peer: i32) {
        if let Ok(api) = api() {
            unsafe { (api.close)(peer) };
        }
    }
}
