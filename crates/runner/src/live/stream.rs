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

use aperture_compositor::{Frames, Handle, Pixels, WindowId};
use tokio::{
    sync::{Notify, broadcast},
    time::Instant,
};
use tracing::warn;

use super::encode::{Format, PipelinePool, Quality, VideoEncoder};
use super::host::{Encoded, Reply, Response};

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

impl Shared {
    fn publish(&self, packet: Packet) {
        let packet = Arc::new(packet);
        let mut latest = self.latest_keyframe.lock().expect("not poisoned");
        *latest = packet.keyframe.then(|| packet.clone());
        let _ = self.packets.send(packet);
    }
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

pub struct Streams {
    compositor: Handle,
    streams: Mutex<HashMap<Key, Arc<Shared>>>,
    pool: Arc<PipelinePool>,
}

impl Streams {
    pub fn new(compositor: Handle) -> Arc<Self> {
        Arc::new(Self {
            compositor,
            streams: Mutex::default(),
            pool: Arc::new(PipelinePool::default()),
        })
    }

    /// Takes a stream, which starts with a keyframe for the new taker. It is encoded for as
    /// long as anyone takes it.
    pub async fn subscribe(
        self: &Arc<Self>,
        key: Key,
    ) -> Result<Subscription, aperture_compositor::Error> {
        if let Some(subscription) = self.join(key) {
            return Ok(subscription);
        }
        // Resolve the encoder first when already probed so we know whether pixels are needed
        // in a single compositor watch call (which renders immediately).
        let encoder = VideoEncoder::try_new(key.format, key.quality, key.fps(), self.pool.clone())
            .and_then(Result::ok);
        let wants_pixels = encoder.as_ref().is_some_and(VideoEncoder::wants_pixels);
        let (frames, pixels) = self.compositor.watch(key.window, wants_pixels).await?;
        let mut streams = self.streams.lock().expect("not poisoned");
        // Someone else may have started it meanwhile.
        if let Some(shared) = streams.get(&key) {
            return Ok(self.take(key, shared));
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
        tokio::spawn(self.clone().encode(key, frames, pixels, encoder, shared));
        Ok(subscription)
    }

    fn join(&self, key: Key) -> Option<Subscription> {
        self.streams
            .lock()
            .expect("not poisoned")
            .get(&key)
            .map(|shared| self.take(key, shared))
    }

    fn take(&self, key: Key, shared: &Arc<Shared>) -> Subscription {
        // Subscribe and inspect `latest_keyframe` under the same lock the encoder holds when
        // publishing packets, so no delta frame can slip between the cached keyframe and
        // the broadcast receiver.
        let (packets, initial) = {
            let latest = shared.latest_keyframe.lock().expect("not poisoned");
            let packets = shared.packets.subscribe();
            let initial = latest.as_ref().map(|packet| {
                Arc::new(Packet {
                    data: packet.data.clone(),
                    time: self.compositor.elapsed(),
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

    /// Encodes the window's frames, each as it replaces the last and no more of them than
    /// the quality has a second. Frames that come meanwhile are skipped, down to the
    /// latest.
    /// The window's pixels in memory, for an encoder that takes them; none, and a word of
    /// why, where the compositor does not give them.
    async fn pixels(&self, window: WindowId) -> Option<Pixels> {
        match self.compositor.pixels(window).await {
            Ok(pixels) => Some(pixels),
            Err(err) => {
                warn!(?window, "an encoder gets no pixels of its window: {err}");
                None
            }
        }
    }

    async fn encode(
        self: Arc<Self>,
        key: Key,
        mut frames: Frames,
        mut pixels: Option<Pixels>,
        encoder: Option<VideoEncoder>,
        shared: Arc<Shared>,
    ) {
        let mut encoder = match encoder {
            Some(encoder) => encoder,
            None => {
                let pool = self.pool.clone();
                let made = tokio::task::spawn_blocking(move || {
                    VideoEncoder::new(key.format, key.quality, key.fps(), pool)
                });
                match made.await {
                    Ok(Ok(encoder)) => encoder,
                    failed => {
                        match failed {
                            Ok(Err(err)) => warn!("no video: {err:#}"),
                            Err(err) => warn!("no video: the encoder was not made: {err}"),
                            Ok(Ok(_)) => unreachable!("taken above"),
                        }
                        self.streams.lock().expect("not poisoned").remove(&key);
                        return;
                    }
                }
            }
        };
        // Held while the encoder takes pixels rather than frames on the GPU.
        if pixels.is_none() && encoder.wants_pixels() {
            pixels = self.pixels(key.window).await;
        }
        let interval = Duration::from_secs(1) / key.fps();
        let apart = interval.saturating_sub(FRAME_SLACK);
        let high_refresh = std::env::var_os("APERTURE_VM_HZ").is_some();
        // When the next frame is due.
        let mut due = Instant::now();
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
        // What the last frame published had counted, see `Frame::changed`.
        let mut counted = 0;
        // Until the first frame is sent: the window is watched anew, and may still have the
        // size it had before it was given another, as a tab has that is made a phone's for
        // whoever watches it from one. Its picture at that size is not sent first: whoever
        // watches would show the tab at that size, and at its own a moment later.
        let mut started = false;
        let sized_by = Instant::now() + SIZED_WITHIN;
        let mut pending = VecDeque::<(Reply, Packet, u64)>::new();
        let mut submitted_texture = None;
        let mut closed = false;
        while !closed || !pending.is_empty() {
            let in_flight = pending.len();
            tokio::select! {
                response = async {
                    let (reply, ..) = pending.front_mut().expect("checked by the guard");
                    reply.await?
                }, if in_flight > 0 => {
                    let (_, mut packet, total) = pending.pop_front().expect("response for pending frame");
                    match response {
                        Ok(Response::Stale { force }) => {
                            keyframe |= force;
                            if pending.is_empty() && let Some(generation) = submitted_texture {
                                again = true;
                                self.compositor.refresh_texture(key.window, generation);
                            }
                        }
                        Ok(Response::Frame(data, idr)) => {
                            packet.changed = total.checked_sub(counted).unwrap_or(total);
                            counted = total;
                            packet.data = data;
                            packet.keyframe = idr;
                            if idr {
                                last_keyframe = Some(Instant::now());
                            }
                            shared.publish(packet);
                            started = true;
                        }
                        Err(err) => {
                            warn!("host encoding failed, switching to guest: {err:#}");
                            pending.clear();
                            encoder.disable_host();
                            again = true;
                            if pixels.is_none() && encoder.wants_pixels() {
                                pixels = self.pixels(key.window).await;
                            }
                            keyframe = true;
                            frames.mark_changed();
                        }
                    }
                }
                () = shared.released.notified() => {
                    if shared.packets.receiver_count() == 0 {
                        pending.clear();
                        encoder.park();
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
                () = tokio::time::sleep(REFINE_AFTER), if refines > 0 => {
                    refines -= 1;
                    again = true;
                    frames.mark_changed();
                }
                // The host accepts at most two outstanding frames on APM2 and APG2.
                changed = async {
                    if in_flight > 0 {
                        tokio::time::sleep_until(due).await;
                    }
                    frames.changed().await
                }, if !closed && in_flight < 2 => {
                    if changed.is_err() {
                        closed = true;
                        continue;
                    }
                    tokio::time::sleep_until(due).await;
                    let Some(frame) = frames.borrow_and_update().clone() else {
                        continue;
                    };
                    if self.retire(key, &shared) {
                        return;
                    }
                    if !started && !frame.sized && Instant::now() < sized_by {
                        continue;
                    }
                    let earliest = Instant::now() + apart;
                    // A faster virtual display must not consume the jitter allowance every frame.
                    due = if high_refresh { (due + interval).max(earliest) } else { earliest };
                    let force = std::mem::take(&mut keyframe);
                    // The count starts over when the window is watched anew.
                    let changed = frame.changed.checked_sub(counted).unwrap_or(frame.changed);
                    let total = frame.changed;
                    submitted_texture = frame.host_texture;
                    let fresh = !std::mem::take(&mut again) || changed > 0;
                    let time = if fresh { frame.time } else { self.compositor.elapsed() };
                    if fresh && key.quality.bitrate().is_some() {
                        refines = REFINES;
                    }
                    // As the encoder takes it: without a last odd row or column.
                    let size = (frame.width & !1, frame.height & !1);
                    let task = tokio::task::spawn_blocking(move || {
                        let encoded = encoder.encode(&frame, force);
                        (encoder, encoded)
                    });
                    let (returned, encoded) = match task.await {
                        Ok(done) => done,
                        Err(err) => {
                            warn!("the video ends: its encoder did: {err}");
                            break;
                        }
                    };
                    encoder = returned;
                    if !encoder.has_host() {
                        // A submission failure invalidates even the earlier in-flight
                        // request, including while waiting for guest pixels.
                        pending.clear();
                    } else if !encoder.wants_pixels() {
                        pixels = None;
                    }
                    // The encoder may have turned to pixels, or to another encoder that
                    // takes them: the next frame comes with them.
                    if pixels.is_none() && encoder.wants_pixels() {
                        pixels = self.pixels(key.window).await;
                    }
                    let failed = encoded.is_err();
                    match encoded {
                        Ok(None) => keyframe = force,
                        Ok(Some(Encoded::Stale)) => {
                            keyframe = force;
                            if let Some(generation) = submitted_texture {
                                again = true;
                                self.compositor.refresh_texture(key.window, generation);
                            }
                        }
                        Ok(Some(Encoded::Pending(reply))) => {
                            let packet = Packet { data: Vec::new(), time, keyframe: false, changed, size };
                            pending.push_back((reply, packet, total));
                        }
                        Ok(Some(Encoded::Ready(data, _))) if data.is_empty() => {}
                        Ok(Some(Encoded::Ready(data, keyframe))) => {
                            counted = total;
                            if keyframe {
                                last_keyframe = Some(Instant::now());
                            }
                            started = true;
                            shared.publish(Packet { data, time, keyframe, changed, size });
                        }
                        Err(err) => {
                            // Told once for a run of frames that fail the same way.
                            if !failing {
                                warn!(window = ?key.window, "failed to encode a frame: {err:#}");
                            }
                            keyframe = true;
                        }
                    }
                    failing = failed;
                }
                // A window that does not come to its size draws nothing more by itself: its
                // picture is sent as it is.
                () = tokio::time::sleep_until(sized_by), if !started => {
                    started = true;
                    frames.mark_changed();
                }
                () = tokio::time::sleep(IDLE_CHECK) => {
                    if self.retire(key, &shared) {
                        return;
                    }
                }
            }
        }
        self.streams.lock().expect("not poisoned").remove(&key);
    }
}
