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
    backend::{self, Encoder, Outcome},
    encode::{Format, PipelinePool, Quality, VideoEncoder},
    host::Codec,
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

pub struct Streams {
    compositor: Handle,
    /// The encoder of the machine whose VM this is.
    host: Option<HostVideo>,
    streams: Mutex<HashMap<Key, Arc<Shared>>>,
    pool: Arc<PipelinePool>,
}

impl Streams {
    pub fn new(compositor: Handle, host: Option<HostVideo>) -> Arc<Self> {
        Arc::new(Self {
            compositor,
            host,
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
        let (frames, encoder) = self.watch(key).await?;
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
        tokio::spawn(self.clone().encode(key, frames, encoder, shared));
        Ok(subscription)
    }

    /// Whether frames of this format are encoded on the host of the VM the session runs in.
    pub fn on_host(&self, format: Format) -> bool {
        self.host.is_some() && Codec::of(format).is_some()
    }

    /// Watches the window for the encoder it goes to, as whoever watches it has it drawn at
    /// once: for the host's where there is one, else for this machine's best. None when that
    /// is yet to be found.
    async fn watch(
        &self,
        key: Key,
    ) -> Result<(Frames, Option<Encoder>), aperture_compositor::Error> {
        let compositor = self.compositor.clone();
        let pool = self.pool.clone();
        if let Some(codec) = Codec::of(key.format)
            && let Some(host) = self.host.clone()
            && let Ok(Some(textures)) = compositor.host_textures(key.window).await
        {
            let frames = compositor.frames(key.window).await?;
            let encoder = Encoder::on_host(host, codec, compositor, key, pool, textures);
            return Ok((frames, Some(encoder)));
        }
        let encoder = VideoEncoder::try_new(key.format, key.quality, key.fps(), pool.clone())
            .and_then(Result::ok);
        let wants_pixels = encoder.as_ref().is_some_and(VideoEncoder::wants_pixels);
        let (frames, pixels) = compositor.watch(key.window, wants_pixels).await?;
        let encoder = encoder.map(|encoder| Encoder::local(compositor, key, pool, encoder, pixels));
        Ok((frames, encoder))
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
    async fn encode(
        self: Arc<Self>,
        key: Key,
        mut frames: Frames,
        encoder: Option<Encoder>,
        shared: Arc<Shared>,
    ) {
        let found = match encoder {
            Some(encoder) => Ok(encoder),
            None => backend::find(key, self.pool.clone()).await.map(|found| {
                Encoder::local(self.compositor.clone(), key, self.pool.clone(), found, None)
            }),
        };
        let mut encoder = match found {
            Ok(encoder) => encoder,
            Err(err) => {
                warn!("no video: {err:#}");
                self.streams.lock().expect("not poisoned").remove(&key);
                return;
            }
        };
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
                    if self.retire(key, &shared) {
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
                        time: if fresh { frame.time } else { self.compositor.elapsed() },
                        // As the encoder takes it: without a last odd row or column.
                        size: (frame.width & !1, frame.height & !1),
                        keyframe: std::mem::take(&mut keyframe),
                        changed: frame.changed,
                    };
                    encoder.submit(frame, submitted.keyframe).await;
                    pending.push_back(submitted);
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
