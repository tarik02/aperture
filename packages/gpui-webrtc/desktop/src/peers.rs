//! The connections JavaScript opens, by the numbers it gives them.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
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
use log::warn;
use rn_gpui_module::{ArrayBuffer, ModuleError};

use crate::{
    frames::{self, Taking},
    ChannelChange, NativeGpuiWebrtcEvents, NativeGpuiWebrtcSpec, StateChange, TrackArrival,
};

struct Peer {
    connection: PeerConnection,
    channels: HashMap<i32, DataChannel>,
    tracks: HashMap<String, MediaStreamTrack>,
    /// The video that is taken, which ends with the connection.
    taking: Vec<Taking>,
}

type Open = Arc<Mutex<HashMap<i32, Peer>>>;

pub struct Peers {
    events: NativeGpuiWebrtcEvents,
    open: Open,
}

/// One for all connections: it has the threads, the codecs and the sound's output.
fn factory() -> &'static PeerConnectionFactory {
    static FACTORY: OnceLock<PeerConnectionFactory> = OnceLock::new();
    FACTORY.get_or_init(|| {
        // Frames are shown as they come: one that waits to be smoothed is one seen late.
        let factory = PeerConnectionFactory::with_zero_playout_delay();
        // Nothing is sent, so nobody is asked for their microphone.
        factory.set_adm_recording_enabled(false);
        if factory.acquire_platform_adm() {
            factory.set_adm_playout_enabled(true);
        } else {
            warn!("connections are silent: this machine has no output for sound");
        }
        factory
    })
}

fn failed(what: &str, why: impl std::fmt::Display) -> ModuleError {
    ModuleError::new(format!("{what}: {why}"))
}

impl Peers {
    /// Not under the lock from here on: what the connection does calls back.
    fn connection(&self, peer: i32) -> Result<PeerConnection, ModuleError> {
        self.open
            .lock()
            .expect("not poisoned")
            .get(&peer)
            .map(|peer| peer.connection.clone())
            .ok_or_else(|| ModuleError::new("the connection is closed"))
    }
}

fn described(kind: &str, sdp: &str) -> Result<SessionDescription, ModuleError> {
    let kind = kind.parse().map_err(ModuleError::new)?;
    SessionDescription::parse(sdp, kind).map_err(|err| failed("the description is not read", err))
}

fn state_name(state: PeerConnectionState) -> &'static str {
    match state {
        PeerConnectionState::New => "new",
        PeerConnectionState::Connecting => "connecting",
        PeerConnectionState::Connected => "connected",
        PeerConnectionState::Disconnected => "disconnected",
        PeerConnectionState::Failed => "failed",
        PeerConnectionState::Closed => "closed",
    }
}

impl NativeGpuiWebrtcSpec for Peers {
    fn new(events: NativeGpuiWebrtcEvents) -> Self {
        Self {
            events,
            open: Arc::default(),
        }
    }

    fn open(&self, peer: i32) -> Result<bool, ModuleError> {
        let connection = factory()
            .create_peer_connection(RtcConfiguration::default())
            .map_err(|err| failed("no connection was made", err))?;

        let events = self.events.clone();
        connection.on_connection_state_change(Some(Box::new(move |state| {
            events.on_state(StateChange {
                peer,
                state: state_name(state).to_owned(),
            });
        })));

        let (events, open) = (self.events.clone(), Arc::downgrade(&self.open));
        connection.on_track(Some(Box::new(move |event| {
            let Some(open) = open.upgrade() else {
                return;
            };
            let track = event.track;
            let id = track.id();
            let (kind, taking) = match &track {
                MediaStreamTrack::Video(video) => ("video", Some(frames::take(video.clone()))),
                MediaStreamTrack::Audio(_) => ("audio", None),
            };
            if let Some(peer) = open.lock().expect("not poisoned").get_mut(&peer) {
                peer.tracks.insert(id.clone(), track);
                peer.taking.extend(taking);
            }
            events.on_track(TrackArrival {
                peer,
                id,
                kind: kind.to_owned(),
            });
        })));

        self.open.lock().expect("not poisoned").insert(
            peer,
            Peer {
                connection,
                channels: HashMap::new(),
                tracks: HashMap::new(),
                taking: Vec::new(),
            },
        );
        Ok(true)
    }

    fn receive(&self, peer: i32, kind: String) -> Result<bool, ModuleError> {
        let media = if kind == "audio" {
            MediaType::Audio
        } else {
            MediaType::Video
        };
        let init = RtpTransceiverInit {
            direction: RtpTransceiverDirection::RecvOnly,
            stream_ids: Vec::new(),
            send_encodings: Vec::new(),
        };
        self.connection(peer)?
            .add_transceiver_for_media(media, init)
            .map_err(|err| failed("the track was not added", err))?;
        Ok(true)
    }

    fn open_channel(
        &self,
        peer: i32,
        channel: i32,
        label: String,
        ordered: bool,
        max_retransmits: Option<i32>,
    ) -> Result<bool, ModuleError> {
        let init = DataChannelInit {
            ordered,
            max_retransmits,
            ..Default::default()
        };
        let made = self
            .connection(peer)?
            .create_data_channel(&label, init)
            .map_err(|err| failed("the channel was not made", err))?;
        let events = self.events.clone();
        made.on_state_change(Some(Box::new(move |state| {
            let state = match state {
                DataChannelState::Connecting => "connecting",
                DataChannelState::Open => "open",
                DataChannelState::Closing => "closing",
                DataChannelState::Closed => "closed",
            };
            events.on_channel(ChannelChange {
                peer,
                channel,
                state: state.to_owned(),
            });
        })));
        if let Some(peer) = self.open.lock().expect("not poisoned").get_mut(&peer) {
            peer.channels.insert(channel, made);
        }
        Ok(true)
    }

    fn send(&self, peer: i32, channel: i32, data: ArrayBuffer) {
        let channel = self
            .open
            .lock()
            .expect("not poisoned")
            .get(&peer)
            .and_then(|peer| peer.channels.get(&channel).cloned());
        // One that closed meanwhile takes nothing, and says so by itself.
        if let Some(channel) = channel {
            let _ = channel.send(&data, true);
        }
    }

    async fn offer(&self, peer: i32) -> Result<String, ModuleError> {
        // Left to the transceivers: what the library asks for by default turns those off that
        // only receive.
        let options = OfferOptions {
            ice_restart: false,
            offer_to_receive_audio: None,
            offer_to_receive_video: None,
        };
        let offer = self
            .connection(peer)?
            .create_offer(options)
            .await
            .map_err(|err| failed("no offer was made", err))?;
        Ok(offer.to_string())
    }

    async fn set_local(&self, peer: i32, r#type: String, sdp: String) -> Result<(), ModuleError> {
        self.connection(peer)?
            .set_local_description(described(&r#type, &sdp)?)
            .await
            .map_err(|err| failed("the offer was not taken", err))
    }

    async fn set_remote(&self, peer: i32, r#type: String, sdp: String) -> Result<(), ModuleError> {
        self.connection(peer)?
            .set_remote_description(described(&r#type, &sdp)?)
            .await
            .map_err(|err| failed("the answer was not taken", err))
    }

    fn set_enabled(&self, peer: i32, track: String, enabled: bool) {
        let track = self
            .open
            .lock()
            .expect("not poisoned")
            .get(&peer)
            .and_then(|peer| peer.tracks.get(&track).cloned());
        if let Some(track) = track {
            track.set_enabled(enabled);
        }
    }

    fn close(&self, peer: i32) {
        let closed = self.open.lock().expect("not poisoned").remove(&peer);
        if let Some(closed) = closed {
            closed.connection.close();
        }
    }
}
