//! What encodes a stream: an encoder of the machine the session runs on, which for a session
//! in a VM is the guest, or the one of the VM's host. The host's is better where there is
//! one; while it fails, the guest's own goes on with the stream.

use std::{sync::Arc, time::Duration};

use anyhow::{Context, bail};
use aperture_compositor::{Frame, Handle, HostTextures, Pixels};
use aperture_vm::HostVideo;
use tokio::{task::JoinHandle, time::Instant};
use tracing::warn;

use super::{
    encode::{PipelinePool, VideoEncoder},
    host::{self, Codec, HostEncoder},
    stream::Key,
};

/// How long after the host's encoder failed it is tried again. Each time in a row that it
/// fails doubles that.
const RETRY_FIRST: Duration = Duration::from_secs(5);
const RETRY_LONGEST: Duration = Duration::from_secs(300);

/// What came of a frame.
pub(super) enum Outcome {
    Encoded {
        /// An access unit, as the format has them.
        data: Vec<u8>,
        keyframe: bool,
    },
    /// The frame could not be had where the encoder takes it. It comes again, for it to take
    /// there.
    Missed,
    Failed(anyhow::Error),
}

enum Backend {
    Local(LocalEncoder),
    Host(HostEncoder),
}

/// The encoder of one stream.
pub(super) struct Encoder {
    compositor: Handle,
    key: Key,
    pool: Arc<PipelinePool>,
    backend: Backend,
    /// None where there is no host to encode this.
    retry: Option<Retry>,
}

impl Encoder {
    pub(super) fn on_host(
        host: HostVideo,
        codec: Codec,
        compositor: Handle,
        key: Key,
        pool: Arc<PipelinePool>,
        textures: HostTextures,
    ) -> Self {
        let encoder = HostEncoder::new(host.clone(), codec, compositor.clone(), key, textures);
        Self {
            compositor,
            key,
            pool,
            backend: Backend::Host(encoder),
            retry: Some(Retry::new(host, codec)),
        }
    }

    pub(super) fn local(
        compositor: Handle,
        key: Key,
        pool: Arc<PipelinePool>,
        encoder: VideoEncoder,
        pixels: Option<Pixels>,
    ) -> Self {
        let encoder = LocalEncoder::new(compositor.clone(), key, encoder, pixels);
        Self {
            compositor,
            key,
            pool,
            backend: Backend::Local(encoder),
            retry: None,
        }
    }

    /// How many frames it takes before the first of them comes out.
    pub(super) fn capacity(&self) -> usize {
        match &self.backend {
            Backend::Local(_) => 1,
            Backend::Host(_) => host::OUTSTANDING,
        }
    }

    pub(super) async fn submit(&mut self, frame: Arc<Frame>, keyframe: bool) {
        match &mut self.backend {
            Backend::Local(encoder) => encoder.submit(frame, keyframe),
            Backend::Host(encoder) => encoder.submit(&frame, keyframe).await,
        }
    }

    /// What came of the oldest frame that was submitted, or why nothing comes of any: see
    /// [`Self::replace`]. Nothing is lost when this is dropped while it waits.
    pub(super) async fn next(&mut self) -> anyhow::Result<Outcome> {
        match &mut self.backend {
            Backend::Local(encoder) => encoder.next().await,
            Backend::Host(encoder) => encoder.next().await,
        }
    }

    /// Forgets the frames submitted, and lets go of what encoded them until the next one.
    pub(super) async fn park(&mut self) {
        match &mut self.backend {
            Backend::Local(encoder) => encoder.park().await,
            Backend::Host(encoder) => encoder.park(),
        }
    }

    /// Goes on with an encoder of this machine after the host's ended with `failure`. An end
    /// of this machine's own is one for good.
    pub(super) async fn replace(&mut self, failure: anyhow::Error) -> anyhow::Result<()> {
        if let Backend::Local(_) = self.backend {
            return Err(failure);
        }
        warn!(window = ?self.key.window, "no video from the host: {failure:#}");
        if let Some(retry) = &mut self.retry {
            retry.failed();
        }
        let encoder = find(self.key, self.pool.clone()).await?;
        let encoder = LocalEncoder::new(self.compositor.clone(), self.key, encoder, None);
        self.backend = Backend::Local(encoder);
        Ok(())
    }

    /// Goes back to the host's encoder when it is time to try that again, and tells whether
    /// it did: the window's next frame is the first that the host can take.
    pub(super) async fn retry(&mut self) -> bool {
        let Some(retry) = &mut self.retry else {
            return false;
        };
        if matches!(self.backend, Backend::Host(_)) || Instant::now() < retry.due {
            return false;
        }
        let Ok(Some(textures)) = self.compositor.host_textures(self.key.window).await else {
            retry.failed();
            return false;
        };
        retry.began = Instant::now();
        self.backend = Backend::Host(HostEncoder::new(
            retry.host.clone(),
            retry.codec,
            self.compositor.clone(),
            self.key,
            textures,
        ));
        true
    }
}

/// Finds an encoder of this machine, which takes a moment the first time.
pub(super) async fn find(key: Key, pool: Arc<PipelinePool>) -> anyhow::Result<VideoEncoder> {
    tokio::task::spawn_blocking(move || VideoEncoder::new(key.format, key.quality, key.fps(), pool))
        .await
        .context("the encoder was not made")?
}

/// When to try the host's encoder again.
struct Retry {
    host: HostVideo,
    codec: Codec,
    /// When it was last tried.
    began: Instant,
    pause: Duration,
    due: Instant,
}

impl Retry {
    fn new(host: HostVideo, codec: Codec) -> Self {
        let now = Instant::now();
        Self {
            host,
            codec,
            began: now,
            pause: Duration::ZERO,
            due: now,
        }
    }

    fn failed(&mut self) {
        // One that worked for long is not one that keeps failing.
        if self.began.elapsed() >= RETRY_LONGEST {
            self.pause = Duration::ZERO;
        }
        self.pause = (self.pause * 2).clamp(RETRY_FIRST, RETRY_LONGEST);
        self.due = Instant::now() + self.pause;
    }
}

type Encoded = anyhow::Result<Option<(Vec<u8>, bool)>>;

/// An encoder of this machine, which works on a thread of its own.
struct LocalEncoder {
    compositor: Handle,
    key: Key,
    /// Here while it has no frame.
    encoder: Option<VideoEncoder>,
    working: Option<JoinHandle<(VideoEncoder, Encoded)>>,
    encoded: Option<Encoded>,
    /// Held while the encoder takes pixels rather than frames on the GPU.
    pixels: Option<Pixels>,
}

impl LocalEncoder {
    fn new(compositor: Handle, key: Key, encoder: VideoEncoder, pixels: Option<Pixels>) -> Self {
        Self {
            compositor,
            key,
            encoder: Some(encoder),
            working: None,
            encoded: None,
            pixels,
        }
    }

    fn submit(&mut self, frame: Arc<Frame>, keyframe: bool) {
        let Some(mut encoder) = self.encoder.take() else {
            return;
        };
        self.working = Some(tokio::task::spawn_blocking(move || {
            let encoded = encoder.encode(&frame, keyframe);
            (encoder, encoded)
        }));
    }

    async fn next(&mut self) -> anyhow::Result<Outcome> {
        if let Some(working) = &mut self.working {
            let (encoder, encoded) = working.await.context("it did not end well")?;
            self.working = None;
            self.encoder = Some(encoder);
            self.encoded = Some(encoded);
        }
        // It may have turned to pixels, or to another encoder that takes them: the next frame
        // comes with them.
        if self.pixels.is_none()
            && self
                .encoder
                .as_ref()
                .is_some_and(VideoEncoder::wants_pixels)
        {
            self.pixels = self.take_pixels().await;
        }
        match self.encoded.take() {
            Some(Ok(Some((data, keyframe)))) if !data.is_empty() => {
                Ok(Outcome::Encoded { data, keyframe })
            }
            Some(Ok(_)) => Ok(Outcome::Missed),
            Some(Err(err)) => Ok(Outcome::Failed(err)),
            None => bail!("no frame was submitted"),
        }
    }

    /// The window's pixels in memory; none, and a word of why, where the compositor does not
    /// give them.
    async fn take_pixels(&self) -> Option<Pixels> {
        let window = self.key.window;
        self.compositor
            .pixels(window)
            .await
            .inspect_err(|err| {
                warn!(?window, "an encoder gets no pixels of its window: {err}");
            })
            .ok()
    }

    async fn park(&mut self) {
        if let Some(working) = self.working.take()
            && let Ok((encoder, _)) = working.await
        {
            self.encoder = Some(encoder);
        }
        self.encoded = None;
        if let Some(encoder) = &mut self.encoder {
            encoder.park();
        }
    }
}
