//! Stream encoding backend: uses the VM host encoder when available, falling back to a local
//! encoder and retrying the host with exponential backoff.

use std::{sync::Arc, time::Duration};

use anyhow::{Context, bail};
use aperture_compositor::{Frame, Handle, HostTexture, HostTextures, Pixels, WindowId};
use aperture_vm::HostVideo;
use tokio::{task::JoinHandle, time::Instant};
use tracing::warn;

use super::{
    encode::{PipelinePool, VideoEncoder},
    host::{self, HostEncoder, HostOutcome, Timing},
    stream::Key,
};

const RETRY_FIRST: Duration = Duration::from_secs(5);
const RETRY_LONGEST: Duration = Duration::from_secs(300);

pub(super) enum Outcome {
    Encoded { data: Vec<u8>, keyframe: bool },
    Missed,
    Failed(anyhow::Error),
}

pub(super) trait FrameSink: Send {
    fn capacity(&self) -> usize;
    fn submit(&mut self, frame: Arc<Frame>, keyframe: bool) -> impl Future<Output = ()> + Send;
    fn next(&mut self) -> impl Future<Output = anyhow::Result<Outcome>> + Send;
    fn park(&mut self) -> impl Future<Output = ()> + Send;
    fn replace(
        &mut self,
        failure: anyhow::Error,
    ) -> impl Future<Output = anyhow::Result<()>> + Send;
    fn retry(&mut self) -> impl Future<Output = bool> + Send;
}

pub(super) trait LocalBackend: Send {
    fn submit(&mut self, frame: Arc<Frame>, keyframe: bool);
    fn next(&mut self) -> impl Future<Output = anyhow::Result<Outcome>> + Send;
    fn park(&mut self) -> impl Future<Output = ()> + Send;
}

pub(super) trait HostSupport: Send {
    type Local: LocalBackend;
    type Textures: Send;

    fn republish(&self, window: WindowId, lost: HostTexture);
    fn host_textures(
        &self,
        window: WindowId,
    ) -> impl Future<Output = Option<Self::Textures>> + Send;
    fn start_local(&self, key: Key) -> impl Future<Output = anyhow::Result<Self::Local>> + Send;
}

pub(super) struct CompositorSupport {
    compositor: Handle,
    pool: Arc<PipelinePool>,
}

impl HostSupport for CompositorSupport {
    type Local = LocalEncoder;
    type Textures = HostTextures;

    fn republish(&self, window: WindowId, lost: HostTexture) {
        self.compositor.republish(window, lost);
    }

    async fn host_textures(&self, window: WindowId) -> Option<HostTextures> {
        self.compositor.host_textures(window).await.ok().flatten()
    }

    async fn start_local(&self, key: Key) -> anyhow::Result<LocalEncoder> {
        let encoder = find(key, self.pool.clone()).await?;
        let pixels = if encoder.wants_pixels() {
            take_pixels(&self.compositor, key.window).await
        } else {
            None
        };
        Ok(LocalEncoder::new(
            self.compositor.clone(),
            key,
            encoder,
            pixels,
        ))
    }
}

enum Backend<S: HostSupport> {
    Local(S::Local),
    Host {
        encoder: HostEncoder,
        _textures: S::Textures,
    },
}

pub(super) struct Encoder<S: HostSupport = CompositorSupport> {
    support: S,
    key: Key,
    backend: Backend<S>,
    retry: Option<Retry>,
}

impl Encoder<CompositorSupport> {
    pub(super) fn on_host(
        host: HostVideo,
        compositor: Handle,
        key: Key,
        pool: Arc<PipelinePool>,
        textures: HostTextures,
    ) -> Self {
        Self::with_host(
            CompositorSupport { compositor, pool },
            host,
            key,
            textures,
            Timing::PRODUCTION,
            RETRY_FIRST,
            RETRY_LONGEST,
        )
    }

    pub(super) fn local(
        compositor: Handle,
        key: Key,
        pool: Arc<PipelinePool>,
        encoder: VideoEncoder,
        pixels: Option<Pixels>,
    ) -> Self {
        let local = LocalEncoder::new(compositor.clone(), key, encoder, pixels);
        Self {
            support: CompositorSupport { compositor, pool },
            key,
            backend: Backend::Local(local),
            retry: None,
        }
    }
}

impl<S: HostSupport> Encoder<S> {
    pub(super) fn with_host(
        support: S,
        host: HostVideo,
        key: Key,
        textures: S::Textures,
        timing: Timing,
        retry_first: Duration,
        retry_longest: Duration,
    ) -> Self {
        let encoder = HostEncoder::new(host.clone(), key, timing);
        Self {
            support,
            key,
            backend: Backend::Host {
                encoder,
                _textures: textures,
            },
            retry: Some(Retry::new(host, timing, retry_first, retry_longest)),
        }
    }
}

impl<S: HostSupport> FrameSink for Encoder<S> {
    fn capacity(&self) -> usize {
        match &self.backend {
            Backend::Local(_) => 1,
            Backend::Host { .. } => host::OUTSTANDING,
        }
    }

    async fn submit(&mut self, frame: Arc<Frame>, keyframe: bool) {
        match &mut self.backend {
            Backend::Local(encoder) => encoder.submit(frame, keyframe),
            Backend::Host { encoder, .. } => encoder.submit(&frame, keyframe).await,
        }
    }

    async fn next(&mut self) -> anyhow::Result<Outcome> {
        match &mut self.backend {
            Backend::Local(encoder) => encoder.next().await,
            Backend::Host { encoder, .. } => match encoder.next().await? {
                HostOutcome::Encoded { data, keyframe } => Ok(Outcome::Encoded { data, keyframe }),
                HostOutcome::Missed(texture) => {
                    self.support.republish(self.key.window, texture);
                    Ok(Outcome::Missed)
                }
            },
        }
    }

    async fn park(&mut self) {
        match &mut self.backend {
            Backend::Local(encoder) => encoder.park().await,
            Backend::Host { encoder, .. } => encoder.park(),
        }
    }

    async fn replace(&mut self, failure: anyhow::Error) -> anyhow::Result<()> {
        if let Backend::Local(_) = self.backend {
            return Err(failure);
        }
        warn!(window = ?self.key.window, "no video from the host: {failure:#}");
        if let Some(retry) = &mut self.retry {
            retry.failed();
        }
        let local = self.support.start_local(self.key).await?;
        self.backend = Backend::Local(local);
        Ok(())
    }

    async fn retry(&mut self) -> bool {
        let Some(retry) = &mut self.retry else {
            return false;
        };
        if matches!(self.backend, Backend::Host { .. }) || Instant::now() < retry.due {
            return false;
        }
        let Some(textures) = self.support.host_textures(self.key.window).await else {
            retry.failed();
            return false;
        };
        retry.began = Instant::now();
        self.backend = Backend::Host {
            encoder: HostEncoder::new(retry.host.clone(), self.key, retry.timing),
            _textures: textures,
        };
        true
    }
}

pub(super) async fn find(key: Key, pool: Arc<PipelinePool>) -> anyhow::Result<VideoEncoder> {
    tokio::task::spawn_blocking(move || VideoEncoder::new(key.format, key.quality, key.fps(), pool))
        .await
        .context("the encoder was not made")?
}

struct Retry {
    host: HostVideo,
    timing: Timing,
    first: Duration,
    longest: Duration,
    began: Instant,
    pause: Duration,
    due: Instant,
}

impl Retry {
    fn new(host: HostVideo, timing: Timing, first: Duration, longest: Duration) -> Self {
        let now = Instant::now();
        Self {
            host,
            timing,
            first,
            longest,
            began: now,
            pause: Duration::ZERO,
            due: now,
        }
    }

    fn failed(&mut self) {
        // Reset backoff after a healthy run so a later transient outage recovers quickly.
        if self.began.elapsed() >= self.longest {
            self.pause = Duration::ZERO;
        }
        self.pause = (self.pause * 2).clamp(self.first, self.longest);
        self.due = Instant::now() + self.pause;
    }
}

type Encoded = anyhow::Result<Option<(Vec<u8>, bool)>>;

pub(super) struct LocalEncoder {
    compositor: Handle,
    key: Key,
    encoder: Option<VideoEncoder>,
    working: Option<JoinHandle<(VideoEncoder, Encoded)>>,
    encoded: Option<Encoded>,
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
}

impl LocalBackend for LocalEncoder {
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
            let (encoder, encoded) = working.await.context("encoder thread panicked")?;
            self.working = None;
            self.encoder = Some(encoder);
            self.encoded = Some(encoded);
        }
        // The encoder may switch from GPU to software pixels mid-stream.
        if self.pixels.is_none()
            && self
                .encoder
                .as_ref()
                .is_some_and(VideoEncoder::wants_pixels)
        {
            self.pixels = take_pixels(&self.compositor, self.key.window).await;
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

async fn take_pixels(compositor: &Handle, window: WindowId) -> Option<Pixels> {
    compositor
        .pixels(window)
        .await
        .inspect_err(|err| {
            warn!(?window, "an encoder gets no pixels of its window: {err}");
        })
        .ok()
}
