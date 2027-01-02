//! Video from the encoder of the machine whose VM the session runs in. The guest draws its
//! windows on that machine's GPU, so the encoder there is only told which texture to take:
//! no pixels pass through the guest. The protocol, APG4, is in `tools/vm-gpu/encode/README.md`.

use std::{collections::VecDeque, time::Duration};

use anyhow::{Context, ensure};
use aperture_compositor::{Frame, Handle, HostTexture, HostTextures};
use aperture_vm::HostVideo;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{
        TcpStream,
        tcp::{OwnedReadHalf, OwnedWriteHalf},
    },
    sync::mpsc,
    task::JoinSet,
    time::{Instant, timeout, timeout_at},
};
use tracing::info;

use super::{backend::Outcome, encode::Format, stream::Key};

/// The requests that may wait for their answers at once.
pub(super) const OUTSTANDING: usize = 2;
const CONNECT_WITHIN: Duration = Duration::from_secs(1);
const ANSWER_WITHIN: Duration = Duration::from_secs(5);
const LARGEST_FRAME: usize = 16 << 20;
/// A texture can be gone before the encoder gets to it. This many in a row are not coming.
const MISSED_AT_MOST: usize = 8;

/// The formats that the host encodes, by the numbers it has for them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub(super) enum Codec {
    H264 = 1,
    H265 = 2,
}

impl Codec {
    /// None for a format that only this machine encodes.
    pub(super) fn of(format: Format) -> Option<Self> {
        match format {
            Format::H264 => Some(Self::H264),
            Format::H265 => Some(Self::H265),
            Format::FullChroma | Format::Vp9 | Format::Vp9FullChroma | Format::Av1 => None,
        }
    }

    /// Whether decoding can start at the unit that begins with this byte; none for a unit that
    /// is no part of a picture.
    fn starts_decoding(self, header: u8) -> Option<bool> {
        match self {
            Self::H264 => match header & 31 {
                5 => Some(true),
                1..=4 => Some(false),
                _ => None,
            },
            Self::H265 => match (header >> 1) & 63 {
                16..=21 => Some(true),
                0..=9 => Some(false),
                _ => None,
            },
        }
    }

    /// Whether an Annex B access unit is a keyframe, which its first slice tells.
    fn is_keyframe(self, data: &[u8]) -> anyhow::Result<bool> {
        data.windows(4)
            .find_map(|unit| match *unit {
                [0, 0, 1, header] => self.starts_decoding(header),
                _ => None,
            })
            .context("the host's frame has no picture")
    }
}

pub(super) struct HostEncoder {
    host: HostVideo,
    codec: Codec,
    compositor: Handle,
    key: Key,
    _textures: HostTextures,
    connection: Option<Connection>,
    /// Why a request could not be made, for [`Self::next`] to tell.
    failure: Option<anyhow::Error>,
    missed: usize,
    size: (u32, u32),
}

impl HostEncoder {
    pub(super) fn new(
        host: HostVideo,
        codec: Codec,
        compositor: Handle,
        key: Key,
        textures: HostTextures,
    ) -> Self {
        Self {
            host,
            codec,
            compositor,
            key,
            _textures: textures,
            connection: None,
            failure: None,
            missed: 0,
            size: (0, 0),
        }
    }

    pub(super) async fn submit(&mut self, frame: &Frame, keyframe: bool) {
        // Once one failed, another would only hide why.
        if self.failure.is_none() {
            self.failure = self.request(frame, keyframe).await.err();
        }
    }

    async fn request(&mut self, frame: &Frame, keyframe: bool) -> anyhow::Result<()> {
        let texture = frame.texture.context("the window is not published")?;
        let size = (frame.width & !1, frame.height & !1);
        let connection = match &mut self.connection {
            Some(connection) => connection,
            None => {
                let connection = timeout(CONNECT_WITHIN, Connection::open(&self.host))
                    .await
                    .context("the host's encoder does not answer")?
                    .context("failed to connect to the host's encoder")?;
                self.connection.insert(connection)
            }
        };
        let request = Request {
            codec: self.codec,
            size,
            fps: self.key.fps(),
            kbps: self.key.quality.bitrate_at(size).unwrap_or(0),
            keyframe,
            texture,
        };
        connection.send(request).await?;
        if self.size != size {
            self.size = size;
            info!(codec = ?self.codec, ?size, quality = ?self.key.quality, "encoding on the host");
        }
        Ok(())
    }

    /// What came of the oldest request. Nothing is lost when this is dropped while it waits.
    pub(super) async fn next(&mut self) -> anyhow::Result<Outcome> {
        if let Some(failure) = self.failure.take() {
            return Err(failure);
        }
        let connection = self.connection.as_mut().context("nothing was asked for")?;
        let (texture, data) = connection.answer().await?;
        if data.is_empty() {
            self.missed += 1;
            ensure!(self.missed < MISSED_AT_MOST, "the host gets no textures");
            self.compositor.republish(self.key.window, texture);
            return Ok(Outcome::Missed);
        }
        self.missed = 0;
        let keyframe = self.codec.is_keyframe(&data)?;
        Ok(Outcome::Encoded { data, keyframe })
    }

    /// Lets go of the host's encoder until the next frame.
    pub(super) fn park(&mut self) {
        self.connection = None;
        self.failure = None;
    }
}

struct Request {
    codec: Codec,
    size: (u32, u32),
    fps: u32,
    /// None bounds the best quality: zero.
    kbps: u32,
    keyframe: bool,
    texture: HostTexture,
}

impl Request {
    const LENGTH: usize = 40;

    fn to_bytes(&self) -> [u8; Self::LENGTH] {
        let mut bytes = [0; Self::LENGTH];
        let (numbers, texture) = bytes.split_at_mut(24);
        let (width, height) = self.size;
        let keyframe = u32::from(self.keyframe);
        for (field, number) in numbers.as_chunks_mut().0.iter_mut().zip([
            self.codec as u32,
            width,
            height,
            self.fps,
            self.kbps,
            keyframe,
        ]) {
            *field = number.to_be_bytes();
        }
        for (field, number) in texture
            .as_chunks_mut()
            .0
            .iter_mut()
            .zip([self.texture.source, self.texture.generation])
        {
            *field = number.to_be_bytes();
        }
        bytes
    }
}

/// An encoder of its own on the host.
struct Connection {
    requests: OwnedWriteHalf,
    answers: mpsc::Receiver<anyhow::Result<Vec<u8>>>,
    /// The requests that wait, each with when its answer has to be here.
    asked: VecDeque<(HostTexture, Instant)>,
    _reader: JoinSet<()>,
}

impl Connection {
    async fn open(host: &HostVideo) -> anyhow::Result<Self> {
        let mut socket = TcpStream::connect(host.address).await?;
        socket.set_nodelay(true)?;
        socket
            .write_all(host.encoder_key.expose().as_bytes())
            .await?;
        let mut protocol = [0; 4];
        socket.read_exact(&mut protocol).await?;
        ensure!(&protocol == b"APG4", "it speaks another protocol");
        let (read, requests) = socket.into_split();
        let (sender, answers) = mpsc::channel(OUTSTANDING);
        let mut reader = JoinSet::new();
        reader.spawn(read_answers(read, sender));
        Ok(Self {
            requests,
            answers,
            asked: VecDeque::new(),
            _reader: reader,
        })
    }

    async fn send(&mut self, request: Request) -> anyhow::Result<()> {
        timeout(ANSWER_WITHIN, self.requests.write_all(&request.to_bytes()))
            .await
            .context("the host's encoder takes no more requests")?
            .context("the host's encoder is gone")?;
        let due = Instant::now() + ANSWER_WITHIN;
        self.asked.push_back((request.texture, due));
        Ok(())
    }

    async fn answer(&mut self) -> anyhow::Result<(HostTexture, Vec<u8>)> {
        let &(texture, due) = self.asked.front().context("nothing was asked for")?;
        let answer = timeout_at(due, self.answers.recv())
            .await
            .context("the host's encoder does not answer")?
            .context("the host's encoder is gone")??;
        self.asked.pop_front();
        Ok((texture, answer))
    }
}

/// Reads on its own, as reading an answer cannot be left off halfway.
async fn read_answers(mut socket: OwnedReadHalf, answers: mpsc::Sender<anyhow::Result<Vec<u8>>>) {
    loop {
        let answer = read_answer(&mut socket).await;
        let last = answer.is_err();
        if answers.send(answer).await.is_err() || last {
            return;
        }
    }
}

async fn read_answer(socket: &mut OwnedReadHalf) -> anyhow::Result<Vec<u8>> {
    let gone = "the host's encoder is gone";
    let length = socket.read_u32().await.context(gone)? as usize;
    ensure!(length <= LARGEST_FRAME, "a frame of {length} bytes");
    let mut data = vec![0; length];
    socket.read_exact(&mut data).await.context(gone)?;
    Ok(data)
}
