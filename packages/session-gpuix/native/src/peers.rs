//! Connections, each with the channels and tracks it has.

use std::{
    collections::HashMap,
    fmt::Display,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
};

use futures::future::BoxFuture;
use libwebrtc::{
    MediaType,
    data_channel::{DataChannel, DataChannelInit, DataChannelState},
    media_stream_track::MediaStreamTrack,
    peer_connection::{OfferOptions, PeerConnection, PeerConnectionState},
    peer_connection_factory::{
        PeerConnectionFactory, RtcConfiguration, native::PeerConnectionFactoryExt,
    },
    rtp_transceiver::{RtpTransceiverDirection, RtpTransceiverInit},
    session_description::{SdpType, SessionDescription},
};
use napi::{
    Env, Error, Result, Task,
    bindgen_prelude::{AsyncTask, Function, Uint8ArraySlice},
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;

use crate::frames::{Feed, Watching};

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

#[napi(string_enum = "lowercase")]
pub enum ConnectionState {
    New,
    Connecting,
    Connected,
    Disconnected,
    Failed,
    Closed,
}

impl From<PeerConnectionState> for ConnectionState {
    fn from(state: PeerConnectionState) -> Self {
        match state {
            PeerConnectionState::New => Self::New,
            PeerConnectionState::Connecting => Self::Connecting,
            PeerConnectionState::Connected => Self::Connected,
            PeerConnectionState::Disconnected => Self::Disconnected,
            PeerConnectionState::Failed => Self::Failed,
            PeerConnectionState::Closed => Self::Closed,
        }
    }
}

#[napi(string_enum = "lowercase")]
pub enum ChannelState {
    Connecting,
    Open,
    Closing,
    Closed,
}

impl From<DataChannelState> for ChannelState {
    fn from(state: DataChannelState) -> Self {
        match state {
            DataChannelState::Connecting => Self::Connecting,
            DataChannelState::Open => Self::Open,
            DataChannelState::Closing => Self::Closing,
            DataChannelState::Closed => Self::Closed,
        }
    }
}

#[napi(string_enum = "lowercase")]
pub enum MediaKind {
    Audio,
    Video,
}

#[napi(string_enum = "lowercase")]
pub enum DescriptionType {
    Offer,
    Answer,
}

impl From<DescriptionType> for SdpType {
    fn from(kind: DescriptionType) -> Self {
        match kind {
            DescriptionType::Offer => Self::Offer,
            DescriptionType::Answer => Self::Answer,
        }
    }
}

/// What becomes of a connection, told from its own threads.
#[napi(discriminant_case = "lowercase")]
pub enum PeerEvent {
    Connection {
        state: ConnectionState,
    },
    /// The state of a channel, by the number that `openChannel` gave.
    Channel {
        channel: u32,
        state: ChannelState,
    },
    /// A track came, which `setEnabled` and `watch` know by its id.
    Track {
        id: String,
        kind: MediaKind,
    },
}

type Tell = ThreadsafeFunction<PeerEvent, (), PeerEvent, napi::Status, false, true>;

#[derive(Default)]
struct Parts {
    channels: Vec<DataChannel>,
    tracks: HashMap<String, MediaStreamTrack>,
    /// The frames of the video tracks, taken until the connection ends.
    feeds: HashMap<String, Feed>,
}

fn held(parts: &Mutex<Parts>) -> MutexGuard<'_, Parts> {
    parts.lock().expect("not poisoned")
}

#[napi]
pub struct Peer {
    connection: PeerConnection,
    parts: Arc<Mutex<Parts>>,
    tell: Arc<Tell>,
}

fn failed(what: &'static str) -> impl Fn(&dyn Display) -> Error {
    move |why| Error::from_reason(format!("{what}: {why}"))
}

#[napi]
impl Peer {
    #[napi(constructor, ts_args_type = "tell: (event: PeerEvent) => void")]
    pub fn new(tell: Function<PeerEvent, ()>) -> Result<Self> {
        let tell = tell
            .build_threadsafe_function()
            .callee_handled::<false>()
            .weak::<true>()
            .build()?;
        let tell: Arc<Tell> = Arc::new(tell);
        let connection = factory()
            .create_peer_connection(RtcConfiguration::default())
            .map_err(|why| failed("no connection was made")(&why))?;
        let parts = Arc::new(Mutex::new(Parts::default()));
        connection.on_connection_state_change(Some(Box::new({
            let tell = tell.clone();
            move |state| {
                let state = state.into();
                tell.call(
                    PeerEvent::Connection { state },
                    ThreadsafeFunctionCallMode::NonBlocking,
                );
            }
        })));
        connection.on_track(Some(Box::new({
            let tell = tell.clone();
            let parts = parts.clone();
            move |event| {
                let id = event.track.id();
                let kind = match &event.track {
                    MediaStreamTrack::Video(video) => {
                        let feed = Feed::of(video.clone());
                        held(&parts).feeds.insert(id.clone(), feed);
                        MediaKind::Video
                    }
                    MediaStreamTrack::Audio(_) => MediaKind::Audio,
                };
                held(&parts).tracks.insert(id.clone(), event.track);
                tell.call(
                    PeerEvent::Track { id, kind },
                    ThreadsafeFunctionCallMode::NonBlocking,
                );
            }
        })));
        Ok(Self {
            connection,
            parts,
            tell,
        })
    }

    /// Asks for a track of the other side.
    #[napi]
    pub fn receive(&self, kind: MediaKind) -> Result<()> {
        let media = match kind {
            MediaKind::Audio => MediaType::Audio,
            MediaKind::Video => MediaType::Video,
        };
        let init = RtpTransceiverInit {
            direction: RtpTransceiverDirection::RecvOnly,
            stream_ids: Vec::new(),
            send_encodings: Vec::new(),
        };
        self.connection
            .add_transceiver_for_media(media, init)
            .map(drop)
            .map_err(|why| failed("the track was not asked for")(&why))
    }

    /// Opens a channel and gives its number. Lost messages are sent again until they arrive
    /// where `maxRetransmits` is left out.
    #[napi]
    pub fn open_channel(
        &self,
        label: String,
        ordered: bool,
        max_retransmits: Option<i32>,
    ) -> Result<u32> {
        let init = DataChannelInit {
            ordered,
            max_retransmits,
            ..Default::default()
        };
        let made = self
            .connection
            .create_data_channel(&label, init)
            .map_err(|why| failed("the channel was not made")(&why))?;
        let mut parts = held(&self.parts);
        let channel = parts.channels.len() as u32;
        made.on_state_change(Some(Box::new({
            let tell = self.tell.clone();
            move |state| {
                let state = state.into();
                tell.call(
                    PeerEvent::Channel { channel, state },
                    ThreadsafeFunctionCallMode::NonBlocking,
                );
            }
        })));
        parts.channels.push(made);
        Ok(channel)
    }

    #[napi]
    pub fn send(&self, channel: u32, data: Uint8ArraySlice) -> Result<()> {
        let channel = held(&self.parts).channels.get(channel as usize).cloned();
        channel.map_or(Ok(()), |channel| {
            channel
                .send(&data, true)
                .map_err(|why| failed("the message was not sent")(&why))
        })
    }

    #[napi(ts_return_type = "Promise<string>")]
    pub fn create_offer(&self) -> AsyncTask<Doing<String>> {
        let connection = self.connection.clone();
        // Left to the transceivers: what the library asks for by default turns those off that
        // only receive.
        let options = OfferOptions {
            ice_restart: false,
            offer_to_receive_audio: None,
            offer_to_receive_video: None,
        };
        doing(async move {
            let offer = connection.create_offer(options).await;
            offer
                .map(|offer| offer.to_string())
                .map_err(|why| failed("no offer was made")(&why))
        })
    }

    #[napi(ts_return_type = "Promise<void>")]
    pub fn set_local_description(
        &self,
        kind: DescriptionType,
        sdp: String,
    ) -> AsyncTask<Doing<()>> {
        let connection = self.connection.clone();
        doing(async move {
            let set = connection.set_local_description(described(kind, &sdp)?);
            set.await
                .map_err(|why| failed("the offer was not taken")(&why))
        })
    }

    #[napi(ts_return_type = "Promise<void>")]
    pub fn set_remote_description(
        &self,
        kind: DescriptionType,
        sdp: String,
    ) -> AsyncTask<Doing<()>> {
        let connection = self.connection.clone();
        doing(async move {
            let set = connection.set_remote_description(described(kind, &sdp)?);
            set.await
                .map_err(|why| failed("the answer was not taken")(&why))
        })
    }

    /// A track that is not enabled is silent, or shows nothing.
    #[napi]
    pub fn set_enabled(&self, track: String, enabled: bool) {
        let track = held(&self.parts).tracks.get(&track).cloned();
        if let Some(track) = track {
            track.set_enabled(enabled);
        }
    }

    /// Looks at a video track, and hears whenever there is another picture to read; none where
    /// the connection has no such track any more.
    #[napi(ts_args_type = "track: string, tell: () => void")]
    pub fn watch(&self, track: String, tell: Function<(), ()>) -> Result<Option<Watching>> {
        let parts = held(&self.parts);
        let feed = parts.feeds.get(&track);
        feed.map(|feed| feed.watch(tell)).transpose()
    }

    #[napi]
    pub fn close(&self) {
        let ended = std::mem::take(&mut *held(&self.parts));
        self.connection.close();
        drop(ended);
    }
}

fn described(kind: DescriptionType, sdp: &str) -> Result<SessionDescription> {
    SessionDescription::parse(sdp, kind.into())
        .map_err(|why| failed("the description is not read")(&why))
}

/// Something of a connection that takes a while, waited for on a thread beside JavaScript's.
pub struct Doing<Done>(Option<BoxFuture<'static, Result<Done>>>);

fn doing<Done>(work: impl Future<Output = Result<Done>> + Send + 'static) -> AsyncTask<Doing<Done>>
where
    Doing<Done>: Task,
{
    AsyncTask::new(Doing(Some(Box::pin(work))))
}

impl<Done> Doing<Done> {
    fn wait(&mut self) -> Result<Done> {
        let work = self.0.take().expect("it is done once");
        futures::executor::block_on(work)
    }
}

impl Task for Doing<String> {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<String> {
        self.wait()
    }

    fn resolve(&mut self, _env: Env, done: String) -> Result<String> {
        Ok(done)
    }
}

impl Task for Doing<()> {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        self.wait()
    }

    fn resolve(&mut self, _env: Env, (): ()) -> Result<()> {
        Ok(())
    }
}
