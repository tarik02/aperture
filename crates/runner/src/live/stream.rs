//! A window's video, encoded once for everyone who takes it alike: the clients that watch
//! the window in one format at one quality get the same stream, and so does a recording
//! of it.
//!
//! A taker that cannot keep up with a stream does not hold it back: it takes one of a
//! lower quality instead (see [`adapt`](super::adapt)), which is encoded beside it.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};

use aperture_compositor::{Frames, Handle, WindowId};
use aperture_vm::HostVideo;
use tokio::{
    sync::{Notify, broadcast},
    time::Instant,
};
use tracing::warn;

use super::{
    backend::{self, Encoder, FrameSink, Outcome},
    encode::{Format, PipelinePool, Quality, VideoEncoder},
};

/// Access units kept for a taker that falls behind; one that falls further misses some and
/// asks for a keyframe.
const BACKLOG: usize = 32;
/// How often a stream at rest looks whether anyone still takes it. Its encoder pipeline is
/// parked back in the pool as soon as the last taker leaves, so keeping the cached keyframe
/// warm for a few seconds holds no encoder resources.
const IDLE_CHECK: Duration = Duration::from_secs(5);
/// The least time between two keyframes that takers ask for. They are large, and a taker
/// that keeps losing frames must not make everyone else pay for one each time.
const KEYFRAME_APART: Duration = Duration::from_millis(300);
/// A window at rest is encoded this many times more, this far apart, at a quality that is a
/// bitrate: each time the encoder has the bitrate to spend on the same picture.
const REFINES: u32 = 4;
const REFINE_AFTER: Duration = Duration::from_millis(250);
/// How long a window that is watched anew may take to draw at the size it was given, before
/// its picture at the size it has is sent all the same.
const SIZED_WITHIN: Duration = Duration::from_secs(1);
/// Frames count as due this early: they come when the window draws, a little off the beat.
const FRAME_SLACK: Duration = Duration::from_millis(3);

/// One encoded frame.
pub struct Packet {
    /// An Annex B access unit.
    pub data: Vec<u8>,
    /// When the frame was drawn, or encoded again, on the compositor's clock.
    pub time: Duration,
    pub keyframe: bool,
    /// How many pixels of the picture changed since the frame before; none for a frame that
    /// is the last one encoded again.
    pub changed: u64,
    /// The picture's size in pixels.
    pub size: (u32, u32),
}

/// Which video of a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Key {
    pub window: WindowId,
    pub format: Format,
    pub quality: Quality,
    /// Frames a second at most; as many as the quality has with none.
    pub fps: Option<u32>,
}

impl Key {
    /// The fewest and the most frames a second a taker may ask for.
    pub const FPS: std::ops::RangeInclusive<u32> = 1..=60;

    pub fn fps(&self) -> u32 {
        self.fps.unwrap_or(self.quality.fps())
    }
}

struct Shared {
    packets: broadcast::Sender<Arc<Packet>>,
    /// Keyframe requested on packet loss or lag, rate-limited by [`KEYFRAME_APART`].
    keyframe: Notify,
    /// Keyframe requested by a new taker joining an active stream, served without delay.
    join_keyframe: Notify,
    /// Woken when a taker drops, so an idle stream parks its encoder pipeline at once.
    released: Notify,
    /// The latest packet emitted, when it is a keyframe with no delta frame after it.
    latest_keyframe: Mutex<Option<Arc<Packet>>>,
}

/// A frame the encoder has.
struct Submitted {
    time: Duration,
    size: (u32, u32),
    /// It was asked to be a keyframe.
    keyframe: bool,
    /// See `Frame::changed`.
    changed: u64,
}

/// A stream, for one taker. The channel closes when the window does.
pub struct Subscription {
    pub key: Key,
    packets: Option<broadcast::Receiver<Arc<Packet>>>,
    initial: Option<Arc<Packet>>,
    shared: Arc<Shared>,
}

impl Subscription {
    /// Asks for a frame decoding can start at. It comes even while the window is at rest,
    /// stamped with the time it is encoded at, and no sooner than [`KEYFRAME_APART`] after
    /// the one before it.
    pub fn keyframe(&self) {
        self.shared.keyframe.notify_one();
    }

    /// The next packet on this stream, yielding any cached initial keyframe immediately.
    pub async fn recv(&mut self) -> Result<Arc<Packet>, broadcast::error::RecvError> {
        if let Some(packet) = self.initial.take() {
            return Ok(packet);
        }
        self.packets
            .as_mut()
            .expect("packets exist until dropped")
            .recv()
            .await
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        // Drop the receiver before checking the count so the encoder sees zero takers.
        self.packets = None;
        if self.shared.packets.receiver_count() == 0 {
            self.shared.released.notify_one();
        }
    }
}

struct Registry {
    streams: Mutex<HashMap<Key, Arc<Shared>>>,
}

impl Registry {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            streams: Mutex::default(),
        })
    }

    fn join(&self, key: Key, elapsed: impl FnOnce() -> Duration) -> Option<Subscription> {
        self.streams
            .lock()
            .expect("not poisoned")
            .get(&key)
            .map(|shared| take(key, shared, elapsed))
    }

    fn insert(
        &self,
        key: Key,
        elapsed: impl FnOnce() -> Duration,
    ) -> (Arc<Shared>, Subscription, bool) {
        let mut streams = self.streams.lock().expect("not poisoned");
        if let Some(shared) = streams.get(&key) {
            return (shared.clone(), take(key, shared, elapsed), false);
        }
        let shared = Arc::new(Shared {
            packets: broadcast::Sender::new(BACKLOG),
            keyframe: Notify::new(),
            join_keyframe: Notify::new(),
            released: Notify::new(),
            latest_keyframe: Mutex::new(None),
        });
        streams.insert(key, shared.clone());
        let subscription = Subscription {
            key,
            packets: Some(shared.packets.subscribe()),
            initial: None,
            shared: shared.clone(),
        };
        (shared, subscription, true)
    }

    /// Forgets the stream when nobody takes it. Takers join under the same lock, so none
    /// joins a stream that is about to end.
    fn retire(&self, key: Key, shared: &Arc<Shared>) -> bool {
        let mut streams = self.streams.lock().expect("not poisoned");
        if shared.packets.receiver_count() > 0 {
            return false;
        }
        streams.remove(&key);
        true
    }

    fn remove(&self, key: Key) {
        self.streams.lock().expect("not poisoned").remove(&key);
    }
}

pub struct Streams {
    compositor: Handle,
    host: Option<HostVideo>,
    registry: Arc<Registry>,
    pool: Arc<PipelinePool>,
}

impl Streams {
    pub fn new(compositor: Handle, host: Option<HostVideo>) -> Arc<Self> {
        Arc::new(Self {
            compositor,
            host,
            registry: Registry::new(),
            pool: Arc::new(PipelinePool::default()),
        })
    }

    /// Takes a stream, which starts with a keyframe for the new taker. It is encoded for as
    /// long as anyone takes it.
    pub async fn subscribe(
        self: &Arc<Self>,
        key: Key,
    ) -> Result<Subscription, aperture_compositor::Error> {
        if let Some(subscription) = self.registry.join(key, || self.compositor.elapsed()) {
            return Ok(subscription);
        }
        let (frames, encoder) = self.watch(key).await?;
        let (shared, subscription, created) =
            self.registry.insert(key, || self.compositor.elapsed());
        if created {
            tokio::spawn(self.clone().encode(key, frames, encoder, shared));
        }
        Ok(subscription)
    }

    /// Whether frames of this format are encoded on the host of the VM the session runs in.
    pub fn on_host(&self, format: Format) -> bool {
        self.host.is_some() && format == Format::H264
    }

    async fn watch(
        &self,
        key: Key,
    ) -> Result<(Frames, Option<Encoder>), aperture_compositor::Error> {
        let compositor = self.compositor.clone();
        let pool = self.pool.clone();
        if self.on_host(key.format)
            && let Some(host) = self.host.clone()
            && let Ok(Some(textures)) = compositor.host_textures(key.window).await
        {
            let frames = compositor.frames(key.window).await?;
            let encoder = Encoder::on_host(host, compositor, key, pool, textures);
            return Ok((frames, Some(encoder)));
        }
        let encoder = VideoEncoder::try_new(key.format, key.quality, key.fps(), pool.clone())
            .and_then(Result::ok);
        let wants_pixels = encoder.as_ref().is_some_and(VideoEncoder::wants_pixels);
        let (frames, pixels) = compositor.watch(key.window, wants_pixels).await?;
        let encoder = encoder.map(|encoder| Encoder::local(compositor, key, pool, encoder, pixels));
        Ok((frames, encoder))
    }

    async fn encode(
        self: Arc<Self>,
        key: Key,
        frames: Frames,
        encoder: Option<Encoder>,
        shared: Arc<Shared>,
    ) {
        let found = match encoder {
            Some(encoder) => Ok(encoder),
            None => backend::find(key, self.pool.clone()).await.map(|found| {
                Encoder::local(self.compositor.clone(), key, self.pool.clone(), found, None)
            }),
        };
        let encoder = match found {
            Ok(encoder) => encoder,
            Err(err) => {
                warn!("no video: {err:#}");
                self.registry.remove(key);
                return;
            }
        };
        let compositor = self.compositor.clone();
        encode_loop(
            self.registry.clone(),
            key,
            frames,
            encoder,
            shared,
            move || compositor.elapsed(),
        )
        .await;
    }
}

fn take(key: Key, shared: &Arc<Shared>, elapsed: impl FnOnce() -> Duration) -> Subscription {
    // Subscribe and inspect `latest_keyframe` under the same lock the encoder holds when
    // publishing packets, so no delta frame can slip between the cached keyframe and
    // the broadcast receiver.
    let (packets, initial) = {
        let latest = shared.latest_keyframe.lock().expect("not poisoned");
        let packets = shared.packets.subscribe();
        let initial = latest.as_ref().map(|packet| {
            Arc::new(Packet {
                data: packet.data.clone(),
                time: elapsed(),
                keyframe: true,
                changed: 0,
                size: packet.size,
            })
        });
        (packets, initial)
    };
    if initial.is_none() {
        shared.join_keyframe.notify_one();
    }
    Subscription {
        key,
        packets: Some(packets),
        initial,
        shared: shared.clone(),
    }
}

async fn encode_loop<E: FrameSink>(
    registry: Arc<Registry>,
    key: Key,
    mut frames: Frames,
    mut encoder: E,
    shared: Arc<Shared>,
    elapsed: impl Fn() -> Duration,
) {
    let apart = (Duration::from_secs(1) / key.fps()).saturating_sub(FRAME_SLACK);
    // When the next frame is due.
    let mut due = Instant::now();
    // A keyframe is owed, and stays so until one came of a frame that was to be one.
    let mut keyframe = true;
    // The frame before this one was not encoded.
    let mut failing = false;
    let mut last_keyframe: Option<Instant> = None;
    // When the keyframe that was asked for is due.
    let mut keyframe_due: Option<Instant> = None;
    // The frame is encoded again, at a rest of the window, rather than drawn anew.
    let mut again = false;
    // How many more times the window is encoded at this rest.
    let mut refines = 0;
    // What the last frame sent had counted, and the last one submitted, see
    // `Frame::changed`.
    let mut counted = 0;
    let mut seen = 0;
    // Until the first frame is sent: the window is watched anew, and may still have the
    // size it had before it was given another, as a tab has that is made a phone's for
    // whoever watches it from one. Its picture at that size is not sent first: whoever
    // watches would show the tab at that size, and at its own a moment later.
    let mut started = false;
    let sized_by = Instant::now() + SIZED_WITHIN;
    let mut pending = VecDeque::<Submitted>::new();
    let mut closed = false;
    while !closed || !pending.is_empty() {
        tokio::select! {
            outcome = encoder.next(), if !pending.is_empty() => {
                let outcome = match outcome {
                    Ok(outcome) => outcome,
                    Err(err) => {
                        if let Err(err) = encoder.replace(err).await {
                            warn!("the video ends: its encoder did: {err:#}");
                            break;
                        }
                        pending.clear();
                        keyframe = true;
                        again = true;
                        frames.mark_changed();
                        continue;
                    }
                };
                let frame = pending.pop_front().expect("checked by the guard");
                match outcome {
                    Outcome::Encoded { data, keyframe: came } => {
                        failing = false;
                        started = true;
                        keyframe |= frame.keyframe && !came;
                        if came {
                            last_keyframe = Some(Instant::now());
                        }
                        // The count starts over when the window is watched anew.
                        let changed = frame.changed.checked_sub(counted).unwrap_or(frame.changed);
                        counted = frame.changed;
                        let packet = Arc::new(Packet {
                            data,
                            time: frame.time,
                            keyframe: came,
                            changed,
                            size: frame.size,
                        });
                        let mut latest = shared.latest_keyframe.lock().expect("not poisoned");
                        *latest = came.then(|| packet.clone());
                        // Nobody taking it right now is fine.
                        let _ = shared.packets.send(packet);
                    }
                    Outcome::Missed => {
                        keyframe |= frame.keyframe;
                        again = true;
                    }
                    Outcome::Failed(err) => {
                        // Told once for a run of frames that fail the same way.
                        if !failing {
                            warn!(window = ?key.window, "failed to encode a frame: {err:#}");
                        }
                        failing = true;
                        keyframe = true;
                    }
                }
            }
            () = shared.released.notified() => {
                let left = {
                    let mut latest = shared.latest_keyframe.lock().expect("not poisoned");
                    let left = shared.packets.receiver_count() == 0;
                    // It is older than the frame that is dropped here.
                    if left && !pending.is_empty() {
                        *latest = None;
                    }
                    left
                };
                if left {
                    encoder.park().await;
                    pending.clear();
                    keyframe = true;
                    refines = 0;
                }
            }
            () = shared.join_keyframe.notified() => {
                keyframe_due = None;
                due = Instant::now();
                keyframe = true;
                again = true;
                frames.mark_changed();
            }
            () = shared.keyframe.notified() => {
                let earliest = last_keyframe.map_or_else(Instant::now, |last| last + KEYFRAME_APART);
                keyframe_due.get_or_insert(earliest.max(Instant::now()));
            }
            () = async { tokio::time::sleep_until(keyframe_due.expect("checked by the guard")).await },
                if keyframe_due.is_some() =>
            {
                keyframe_due = None;
                keyframe = true;
                again = true;
                frames.mark_changed();
            }
            // Not before a frame is due: one that waits for that takes no more of them.
            () = tokio::time::sleep_until(due.max(Instant::now() + REFINE_AFTER)), if refines > 0 => {
                refines -= 1;
                again = true;
                frames.mark_changed();
            }
            changed = async {
                tokio::time::sleep_until(due).await;
                frames.changed().await
            }, if !closed && pending.len() < encoder.capacity() => {
                // The window closed.
                if changed.is_err() {
                    closed = true;
                    continue;
                }
                let Some(frame) = frames.borrow_and_update().clone() else {
                    continue;
                };
                if registry.retire(key, &shared) {
                    return;
                }
                if !started && !frame.sized && Instant::now() < sized_by {
                    continue;
                }
                if encoder.retry().await {
                    keyframe = true;
                    frames.mark_changed();
                    continue;
                }
                due = Instant::now() + apart;
                let fresh = !std::mem::take(&mut again) || frame.changed != seen;
                seen = frame.changed;
                if fresh && key.quality.bitrate().is_some() {
                    refines = REFINES;
                }
                let submitted = Submitted {
                    time: if fresh { frame.time } else { elapsed() },
                    size: (frame.width & !1, frame.height & !1),
                    keyframe: std::mem::take(&mut keyframe),
                    changed: frame.changed,
                };
                encoder.submit(frame, submitted.keyframe).await;
                pending.push_back(submitted);
            }
            () = tokio::time::sleep_until(sized_by), if !started => {
                started = true;
                frames.mark_changed();
            }
            () = tokio::time::sleep(IDLE_CHECK) => {
                if registry.retire(key, &shared) {
                    return;
                }
            }
        }
    }
    registry.remove(key);
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        net::SocketAddrV4,
        sync::{Arc, Mutex},
        time::Duration,
    };

    use aperture_compositor::{Frame, HostTexture, WindowId};
    use aperture_vm::{HostVideo, Secret};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::{Notify, watch},
        time::timeout,
    };

    use super::*;
    use crate::live::{
        backend::{Encoder, HostSupport, LocalBackend, Outcome},
        host::Timing,
    };

    fn test_frame(changed: u64, texture: Option<HostTexture>) -> Arc<Frame> {
        Arc::new(Frame {
            width: 640,
            height: 481,
            scale: 1.0,
            sized: true,
            rgba: Vec::new(),
            buffer: None,
            texture,
            time: Duration::from_millis(changed * 10),
            changed,
        })
    }

    fn test_key() -> Key {
        Key {
            window: WindowId(1),
            format: Format::H264,
            quality: Quality::Full,
            fps: Some(60),
        }
    }

    struct GatedSink {
        hold_changed: u64,
        submitted: Arc<Notify>,
        release: Arc<Notify>,
        parked: Arc<Notify>,
        queue: VecDeque<(u64, bool)>,
    }

    impl FrameSink for GatedSink {
        fn capacity(&self) -> usize {
            1
        }

        async fn submit(&mut self, frame: Arc<Frame>, keyframe: bool) {
            self.queue.push_back((frame.changed, keyframe));
            if frame.changed == self.hold_changed {
                self.submitted.notify_one();
            }
        }

        async fn next(&mut self) -> anyhow::Result<Outcome> {
            let &(changed, keyframe) = self.queue.front().expect("pending frame");
            if changed == self.hold_changed {
                self.release.notified().await;
            }
            self.queue.pop_front();
            Ok(Outcome::Encoded {
                data: format!("frame-{changed}").into_bytes(),
                keyframe,
            })
        }

        async fn park(&mut self) {
            self.queue.clear();
            self.parked.notify_one();
        }

        async fn replace(&mut self, failure: anyhow::Error) -> anyhow::Result<()> {
            Err(failure)
        }

        async fn retry(&mut self) -> bool {
            false
        }
    }

    #[tokio::test]
    async fn returning_viewer_sees_newest_picture() {
        let registry = Registry::new();
        let key = test_key();
        let (tx, rx) = watch::channel(Some(test_frame(1, None)));
        let (shared, mut first_viewer, created) = registry.insert(key, || Duration::from_secs(1));
        assert!(created);

        let submitted = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let parked = Arc::new(Notify::new());
        let sink = GatedSink {
            hold_changed: 2,
            submitted: submitted.clone(),
            release: release.clone(),
            parked: parked.clone(),
            queue: VecDeque::new(),
        };
        let task = tokio::spawn(encode_loop(registry.clone(), key, rx, sink, shared, || {
            Duration::from_secs(1)
        }));

        // First viewer receives keyframe K1; latest_keyframe now caches K1.
        let packet1 = timeout(Duration::from_secs(2), first_viewer.recv())
            .await
            .expect("first packet in time")
            .expect("first packet");
        assert_eq!(packet1.data, b"frame-1");
        assert!(packet1.keyframe);

        // Window draws frame 2; wait until frame 2 is submitted and still in flight.
        tx.send_replace(Some(test_frame(2, None)));
        timeout(Duration::from_secs(2), submitted.notified())
            .await
            .expect("frame 2 submitted");

        // Last viewer leaves while frame 2 is still encoding, dropping frame 2 on park.
        drop(first_viewer);
        timeout(Duration::from_secs(2), parked.notified())
            .await
            .expect("stream parked after last viewer left");

        // A returning viewer joins before IDLE_CHECK retires the stream.
        let mut returning = registry
            .join(key, || Duration::from_secs(2))
            .expect("stream stays alive until idle check");
        release.notify_waiters();

        let packet2 = timeout(Duration::from_secs(2), returning.recv())
            .await
            .expect("returning viewer gets fresh frame")
            .expect("packet");
        assert_eq!(
            packet2.data, b"frame-2",
            "returning viewer must not receive stale cached keyframe"
        );
        assert!(packet2.keyframe);

        drop(returning);
        drop(tx);
        task.abort();
    }

    struct TestLocal {
        queued: Option<bool>,
    }

    impl LocalBackend for TestLocal {
        fn submit(&mut self, _frame: Arc<Frame>, keyframe: bool) {
            self.queued = Some(keyframe);
        }

        async fn next(&mut self) -> anyhow::Result<Outcome> {
            let keyframe = self.queued.take().expect("submitted");
            Ok(Outcome::Encoded {
                data: b"LOCAL".to_vec(),
                keyframe,
            })
        }

        async fn park(&mut self) {
            self.queued = None;
        }
    }

    #[derive(Clone)]
    struct TestSupport {
        republished: Arc<Mutex<Vec<HostTexture>>>,
    }

    impl HostSupport for TestSupport {
        type Local = TestLocal;
        type Textures = ();

        fn republish(&self, _window: WindowId, lost: HostTexture) {
            self.republished.lock().expect("lock").push(lost);
        }

        async fn host_textures(&self, _window: WindowId) -> Option<()> {
            Some(())
        }

        async fn start_local(&self, _key: Key) -> anyhow::Result<TestLocal> {
            Ok(TestLocal { queued: None })
        }
    }

    #[derive(Clone, Copy)]
    enum HostMode {
        Encode(u8),
        MissOnce(u8),
        Close,
        Hang,
    }

    #[derive(Debug)]
    struct RecordedRequest {
        width: u32,
        height: u32,
        fps: u32,
        kbps: u32,
        force_idr: u32,
        source: u64,
        generation: u64,
    }

    async fn start_stand_in_host(
        key: String,
        mode: Arc<Mutex<HostMode>>,
        requests: Arc<Mutex<Vec<RecordedRequest>>>,
    ) -> (SocketAddrV4, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = match listener.local_addr().expect("addr") {
            std::net::SocketAddr::V4(v4) => v4,
            _ => unreachable!("IPv4 loopback"),
        };
        let task = tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let expected = key.clone();
                let mode = mode.clone();
                let requests = requests.clone();
                tokio::spawn(async move {
                    let mut auth = [0u8; 64];
                    if socket.read_exact(&mut auth).await.is_err() || auth != expected.as_bytes() {
                        return;
                    }
                    if socket.write_all(b"APG3").await.is_err() {
                        return;
                    }
                    loop {
                        let mut buf = [0u8; 36];
                        if socket.read_exact(&mut buf).await.is_err() {
                            return;
                        }
                        let force_idr = u32::from_be_bytes(buf[16..20].try_into().unwrap());
                        let req = RecordedRequest {
                            width: u32::from_be_bytes(buf[0..4].try_into().unwrap()),
                            height: u32::from_be_bytes(buf[4..8].try_into().unwrap()),
                            fps: u32::from_be_bytes(buf[8..12].try_into().unwrap()),
                            kbps: u32::from_be_bytes(buf[12..16].try_into().unwrap()),
                            force_idr,
                            source: u64::from_be_bytes(buf[20..28].try_into().unwrap()),
                            generation: u64::from_be_bytes(buf[28..36].try_into().unwrap()),
                        };
                        requests.lock().expect("lock").push(req);

                        let action = {
                            let mut current = mode.lock().expect("lock");
                            let action = *current;
                            if let HostMode::MissOnce(tag) = action {
                                *current = HostMode::Encode(tag);
                            }
                            action
                        };
                        match action {
                            HostMode::MissOnce(_) => {
                                if socket.write_all(&0u32.to_be_bytes()).await.is_err() {
                                    return;
                                }
                            }
                            HostMode::Encode(tag) => {
                                let nal = if force_idr != 0 { 0x65 } else { 0x41 };
                                let payload = [0u8, 0, 1, nal, tag];
                                let len = (payload.len() as u32).to_be_bytes();
                                if socket.write_all(&len).await.is_err()
                                    || socket.write_all(&payload).await.is_err()
                                {
                                    return;
                                }
                            }
                            HostMode::Close => return,
                            HostMode::Hang => {
                                std::future::pending::<()>().await;
                            }
                        }
                    }
                });
            }
        });
        (addr, task)
    }

    #[tokio::test]
    async fn apg3_frames_missed_texture_and_fallback_recovery() {
        let encoder_key = "a".repeat(64);
        let mode = Arc::new(Mutex::new(HostMode::MissOnce(1)));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (addr, server) =
            start_stand_in_host(encoder_key.clone(), mode.clone(), requests.clone()).await;

        let source_id = 0x1122_3344_5566_7788;
        let host = HostVideo {
            address: addr,
            encoder_key: Secret::new(encoder_key),
            texture_key: Secret::new("b".repeat(64)),
        };
        let support = TestSupport {
            republished: Arc::new(Mutex::new(Vec::new())),
        };
        let key = test_key();
        let encoder = Encoder::with_host(
            support.clone(),
            host,
            key,
            (),
            Timing {
                connect: Duration::from_millis(150),
                answer: Duration::from_millis(150),
            },
            Duration::from_millis(80),
            Duration::from_millis(160),
        );

        let registry = Registry::new();
        let (tx, rx) = watch::channel(Some(test_frame(
            1,
            Some(HostTexture {
                source: source_id,
                generation: 1,
            }),
        )));
        let (shared, mut viewer, _) = registry.insert(key, || Duration::from_secs(1));
        let task = tokio::spawn(encode_loop(
            registry.clone(),
            key,
            rx,
            encoder,
            shared,
            || Duration::from_secs(1),
        ));

        // 1. Missed texture on gen 1 triggers republish; gen 2 still asks for IDR and succeeds.
        timeout(Duration::from_secs(2), async {
            while support.republished.lock().expect("lock").is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("republish after missed texture");
        assert_eq!(
            support.republished.lock().expect("lock")[0],
            HostTexture {
                source: source_id,
                generation: 1,
            }
        );

        tx.send_replace(Some(test_frame(
            2,
            Some(HostTexture {
                source: source_id,
                generation: 2,
            }),
        )));
        let idr = timeout(Duration::from_secs(2), viewer.recv())
            .await
            .expect("host IDR in time")
            .expect("host IDR");
        assert!(idr.keyframe);
        assert_eq!(idr.size, (640, 480));
        assert_eq!(idr.data, [0, 0, 1, 0x65, 1]);

        {
            let recorded = requests.lock().expect("lock");
            assert_eq!(recorded.len(), 2);
            assert_eq!(recorded[0].width, 640);
            assert_eq!(recorded[0].height, 480);
            assert_eq!(recorded[0].fps, 60);
            assert_eq!(recorded[0].kbps, 0);
            assert_eq!(recorded[0].force_idr, 1);
            assert_eq!(recorded[0].source, source_id);
            assert_eq!(recorded[0].generation, 1);
            assert_eq!(
                recorded[1].force_idr, 1,
                "IDR stays owed after missed texture"
            );
            assert_eq!(recorded[1].generation, 2);
        }

        // 2. Next frame on the same connection is a non-IDR delta frame.
        tx.send_replace(Some(test_frame(
            3,
            Some(HostTexture {
                source: source_id,
                generation: 3,
            }),
        )));
        let delta = timeout(Duration::from_secs(2), viewer.recv())
            .await
            .expect("host delta in time")
            .expect("host delta");
        assert!(!delta.keyframe);
        assert_eq!(delta.data, [0, 0, 1, 0x41, 1]);

        // 3. Host closes the connection -> stream falls back to local encoder.
        *mode.lock().expect("lock") = HostMode::Close;
        tx.send_replace(Some(test_frame(
            4,
            Some(HostTexture {
                source: source_id,
                generation: 4,
            }),
        )));
        let local1 = timeout(Duration::from_secs(2), viewer.recv())
            .await
            .expect("local fallback after close")
            .expect("local packet");
        assert_eq!(local1.data, b"LOCAL");
        assert!(local1.keyframe);

        // Host recovers -> after retry backoff, stream returns to host encoding.
        *mode.lock().expect("lock") = HostMode::Encode(2);
        tokio::time::sleep(Duration::from_millis(120)).await;
        tx.send_replace(Some(test_frame(
            5,
            Some(HostTexture {
                source: source_id,
                generation: 5,
            }),
        )));
        let back1 = timeout(Duration::from_secs(2), viewer.recv())
            .await
            .expect("host recovery after close")
            .expect("host packet");
        assert!(back1.keyframe);
        assert_eq!(back1.data, [0, 0, 1, 0x65, 2]);

        // 4. Host hangs -> answer timeout triggers fallback to local encoder, then recovers again.
        *mode.lock().expect("lock") = HostMode::Hang;
        tx.send_replace(Some(test_frame(
            6,
            Some(HostTexture {
                source: source_id,
                generation: 6,
            }),
        )));
        let local2 = timeout(Duration::from_secs(2), viewer.recv())
            .await
            .expect("local fallback after hang")
            .expect("local packet");
        assert_eq!(local2.data, b"LOCAL");
        assert!(local2.keyframe);

        *mode.lock().expect("lock") = HostMode::Encode(3);
        tokio::time::sleep(Duration::from_millis(200)).await;
        tx.send_replace(Some(test_frame(
            7,
            Some(HostTexture {
                source: source_id,
                generation: 7,
            }),
        )));
        let back2 = timeout(Duration::from_secs(2), viewer.recv())
            .await
            .expect("host recovery after hang")
            .expect("host packet");
        assert!(back2.keyframe);
        assert_eq!(back2.data, [0, 0, 1, 0x65, 3]);

        drop(viewer);
        drop(tx);
        task.abort();
        server.abort();
    }
}
