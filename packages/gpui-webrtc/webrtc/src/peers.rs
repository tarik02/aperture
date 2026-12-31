//! The connections the app opens, by the numbers it gives them.

use std::{
    collections::HashMap,
    fmt::Display,
    future::Future,
    sync::{LazyLock, Mutex, MutexGuard, OnceLock},
};

use libwebrtc::{
    data_channel::{DataChannel, DataChannelInit, DataChannelState},
    media_stream_track::MediaStreamTrack,
    peer_connection::{OfferOptions, PeerConnection, PeerConnectionState},
    peer_connection_factory::{
        native::PeerConnectionFactoryExt, PeerConnectionFactory, RtcConfiguration,
    },
    rtp_transceiver::{RtpTransceiverDirection, RtpTransceiverInit},
    session_description::SessionDescription,
    MediaType,
};

use crate::{
    abi::Text,
    events,
    frames::{self, Taking},
};

struct Peer {
    connection: PeerConnection,
    channels: HashMap<i32, DataChannel>,
    tracks: HashMap<String, MediaStreamTrack>,
    /// The video that is taken, which ends with the connection.
    taking: Vec<Taking>,
}

static OPEN: LazyLock<Mutex<HashMap<i32, Peer>>> = LazyLock::new(Mutex::default);

fn all() -> MutexGuard<'static, HashMap<i32, Peer>> {
    OPEN.lock().expect("not poisoned")
}

/// Not under the lock from here on: what the connection does calls back.
fn connection(peer: i32) -> Option<PeerConnection> {
    all().get(&peer).map(|peer| peer.connection.clone())
}

/// One for all connections: it has the threads, the codecs and the sound's output.
fn factory() -> &'static PeerConnectionFactory {
    static FACTORY: OnceLock<PeerConnectionFactory> = OnceLock::new();
    FACTORY.get_or_init(|| {
        // Frames are shown as they come: one that waits to be smoothed is one seen late.
        let factory = PeerConnectionFactory::with_zero_playout_delay();
        // Nothing is sent, so nobody is asked for their microphone.
        factory.set_adm_recording_enabled(false);
        // Where there is no output for sound, connections are silent.
        if factory.acquire_platform_adm() {
            factory.set_adm_playout_enabled(true);
        }
        factory
    })
}

pub unsafe extern "C" fn open(peer: i32) -> bool {
    let Ok(connection) = factory().create_peer_connection(RtcConfiguration::default()) else {
        return false;
    };
    connection.on_connection_state_change(Some(Box::new(move |state| {
        let state = match state {
            PeerConnectionState::New => "new",
            PeerConnectionState::Connecting => "connecting",
            PeerConnectionState::Connected => "connected",
            PeerConnectionState::Disconnected => "disconnected",
            PeerConnectionState::Failed => "failed",
            PeerConnectionState::Closed => "closed",
        };
        (events().state)(peer, Text::of(state));
    })));
    connection.on_track(Some(Box::new(move |event| {
        let track = event.track;
        let id = track.id();
        let (kind, taking) = match &track {
            MediaStreamTrack::Video(video) => ("video", Some(frames::take(video.clone()))),
            MediaStreamTrack::Audio(_) => ("audio", None),
        };
        if let Some(peer) = all().get_mut(&peer) {
            peer.tracks.insert(id.clone(), track);
            peer.taking.extend(taking);
        }
        (events().track)(peer, Text::of(&id), Text::of(kind));
    })));
    let made = Peer {
        connection,
        channels: HashMap::new(),
        tracks: HashMap::new(),
        taking: Vec::new(),
    };
    all().insert(peer, made);
    true
}

pub unsafe extern "C" fn receive(peer: i32, video: bool) -> bool {
    let media = if video {
        MediaType::Video
    } else {
        MediaType::Audio
    };
    let init = RtpTransceiverInit {
        direction: RtpTransceiverDirection::RecvOnly,
        stream_ids: Vec::new(),
        send_encodings: Vec::new(),
    };
    connection(peer).is_some_and(|peer| peer.add_transceiver_for_media(media, init).is_ok())
}

pub unsafe extern "C" fn open_channel(
    peer: i32,
    channel: i32,
    label: Text,
    ordered: bool,
    max_retransmits: i32,
) -> bool {
    let init = DataChannelInit {
        ordered,
        max_retransmits: (max_retransmits >= 0).then_some(max_retransmits),
        ..Default::default()
    };
    // Safety: within the call.
    let label = unsafe { label.read() };
    let Some(Ok(made)) = connection(peer).map(|peer| peer.create_data_channel(&label, init)) else {
        return false;
    };
    made.on_state_change(Some(Box::new(move |state| {
        let state = match state {
            DataChannelState::Connecting => "connecting",
            DataChannelState::Open => "open",
            DataChannelState::Closing => "closing",
            DataChannelState::Closed => "closed",
        };
        (events().channel)(peer, channel, Text::of(state));
    })));
    if let Some(peer) = all().get_mut(&peer) {
        peer.channels.insert(channel, made);
    }
    true
}

pub unsafe extern "C" fn send(peer: i32, channel: i32, data: *const u8, length: usize) {
    let channel = all()
        .get(&peer)
        .and_then(|peer| peer.channels.get(&channel).cloned());
    // One that closed meanwhile takes nothing, and says so by itself.
    if let Some(channel) = channel {
        // Safety: whoever sends has the bytes until the call is over.
        let _ = channel.send(unsafe { std::slice::from_raw_parts(data, length) }, true);
    }
}

/// Does what takes a while on a thread of its own, and tells what came of it.
fn call<Work>(peer: i32, call: u64, work: impl FnOnce(PeerConnection) -> Work + Send + 'static)
where
    Work: Future<Output = Result<String, String>>,
{
    std::thread::spawn(move || {
        let done = match connection(peer) {
            Some(peer) => futures::executor::block_on(work(peer)),
            None => Err("the connection is closed".to_owned()),
        };
        let (worked, said) = match &done {
            Ok(said) => (true, said),
            Err(why) => (false, why),
        };
        (events().done)(call, worked, Text::of(said));
    });
}

fn failed(what: &'static str) -> impl Fn(&dyn Display) -> String {
    move |why| format!("{what}: {why}")
}

pub unsafe extern "C" fn offer(peer: i32, number: u64) {
    // Left to the transceivers: what the library asks for by default turns those off that
    // only receive.
    let options = OfferOptions {
        ice_restart: false,
        offer_to_receive_audio: None,
        offer_to_receive_video: None,
    };
    call(peer, number, |peer| async move {
        let offer = peer.create_offer(options).await;
        offer
            .map(|offer| offer.to_string())
            .map_err(|why| failed("no offer was made")(&why))
    });
}

fn described(kind: &str, sdp: &str) -> Result<SessionDescription, String> {
    let failed = failed("the description is not read");
    let kind = kind.parse().map_err(|why: &str| failed(&why))?;
    SessionDescription::parse(sdp, kind).map_err(|why| failed(&why))
}

pub unsafe extern "C" fn set_local(peer: i32, number: u64, kind: Text, sdp: Text) {
    // Safety: within the call.
    let (kind, sdp) = unsafe { (kind.read(), sdp.read()) };
    call(peer, number, |peer| async move {
        let set = peer.set_local_description(described(&kind, &sdp)?).await;
        set.map(|()| String::new())
            .map_err(|why| failed("the offer was not taken")(&why))
    });
}

pub unsafe extern "C" fn set_remote(peer: i32, number: u64, kind: Text, sdp: Text) {
    // Safety: within the call.
    let (kind, sdp) = unsafe { (kind.read(), sdp.read()) };
    call(peer, number, |peer| async move {
        let set = peer.set_remote_description(described(&kind, &sdp)?).await;
        set.map(|()| String::new())
            .map_err(|why| failed("the answer was not taken")(&why))
    });
}

pub unsafe extern "C" fn set_enabled(peer: i32, track: Text, enabled: bool) {
    // Safety: within the call.
    let track = unsafe { track.read() };
    let track = all()
        .get(&peer)
        .and_then(|peer| peer.tracks.get(&track).cloned());
    if let Some(track) = track {
        track.set_enabled(enabled);
    }
}

pub unsafe extern "C" fn close(peer: i32) {
    let closed = all().remove(&peer);
    if let Some(closed) = closed {
        closed.connection.close();
    }
}
