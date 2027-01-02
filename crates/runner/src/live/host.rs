//! APG3 client for encoding frames on the VM host's GPU without copying pixels into the guest.
//! Protocol details are in `tools/vm-gpu/encode/README.md`.

use std::{collections::VecDeque, time::Duration};

use anyhow::{Context, ensure};
use aperture_compositor::{Frame, HostTexture};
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

use super::stream::Key;

/// Maximum requests in flight on one APG3 connection.
pub(super) const OUTSTANDING: usize = 2;
const CONNECT_WITHIN: Duration = Duration::from_secs(1);
const ANSWER_WITHIN: Duration = Duration::from_secs(5);
const LARGEST_FRAME: usize = 16 << 20;
/// Consecutive missed textures before falling back to the guest encoder.
const MISSED_AT_MOST: usize = 8;

#[derive(Clone, Copy)]
pub(super) struct Timing {
    pub connect: Duration,
    pub answer: Duration,
}

impl Timing {
    pub const PRODUCTION: Self = Self {
        connect: CONNECT_WITHIN,
        answer: ANSWER_WITHIN,
    };
}

pub(super) enum HostOutcome {
    Encoded { data: Vec<u8>, keyframe: bool },
    Missed(HostTexture),
}

pub(super) struct HostEncoder {
    host: HostVideo,
    key: Key,
    timing: Timing,
    connection: Option<Connection>,
    failure: Option<anyhow::Error>,
    missed: usize,
    size: (u32, u32),
}

impl HostEncoder {
    pub(super) fn new(host: HostVideo, key: Key, timing: Timing) -> Self {
        Self {
            host,
            key,
            timing,
            connection: None,
            failure: None,
            missed: 0,
            size: (0, 0),
        }
    }

    pub(super) async fn submit(&mut self, frame: &Frame, keyframe: bool) {
        // Keep the first failure so a second pipelined submit does not hide why it failed.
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
                let connection = timeout(self.timing.connect, Connection::open(&self.host))
                    .await
                    .context("the host encoder did not answer")?
                    .context("failed to connect to the host encoder")?;
                self.connection.insert(connection)
            }
        };
        let request = Request {
            size,
            fps: self.key.fps(),
            kbps: self.key.quality.bitrate_at(size).unwrap_or(0),
            keyframe,
            texture,
        };
        connection.send(request, self.timing.answer).await?;
        if self.size != size {
            self.size = size;
            info!(?size, quality = ?self.key.quality, "encoding on the host");
        }
        Ok(())
    }

    /// Returns the oldest pending answer; safe to cancel while waiting.
    pub(super) async fn next(&mut self) -> anyhow::Result<HostOutcome> {
        if let Some(failure) = self.failure.take() {
            return Err(failure);
        }
        let connection = self.connection.as_mut().context("nothing was asked for")?;
        let (texture, data) = connection.answer().await?;
        if data.is_empty() {
            self.missed += 1;
            ensure!(self.missed < MISSED_AT_MOST, "the host gets no textures");
            return Ok(HostOutcome::Missed(texture));
        }
        self.missed = 0;
        let keyframe = is_keyframe(&data)?;
        Ok(HostOutcome::Encoded { data, keyframe })
    }

    pub(super) fn park(&mut self) {
        self.connection = None;
        self.failure = None;
    }
}

struct Request {
    size: (u32, u32),
    fps: u32,
    kbps: u32,
    keyframe: bool,
    texture: HostTexture,
}

impl Request {
    const LENGTH: usize = 36;

    fn to_bytes(&self) -> [u8; Self::LENGTH] {
        let mut bytes = [0; Self::LENGTH];
        let (numbers, texture) = bytes.split_at_mut(20);
        let (width, height) = self.size;
        let keyframe = u32::from(self.keyframe);
        for (field, number) in numbers
            .as_chunks_mut()
            .0
            .iter_mut()
            .zip([width, height, self.fps, self.kbps, keyframe])
        {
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

struct Connection {
    requests: OwnedWriteHalf,
    answers: mpsc::Receiver<anyhow::Result<Vec<u8>>>,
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
        ensure!(&protocol == b"APG3", "it speaks another protocol");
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

    async fn send(&mut self, request: Request, within: Duration) -> anyhow::Result<()> {
        timeout(within, self.requests.write_all(&request.to_bytes()))
            .await
            .context("the host encoder takes no more requests")?
            .context("the host encoder is gone")?;
        let due = Instant::now() + within;
        self.asked.push_back((request.texture, due));
        Ok(())
    }

    async fn answer(&mut self) -> anyhow::Result<(HostTexture, Vec<u8>)> {
        let &(texture, due) = self.asked.front().context("nothing was asked for")?;
        let answer = timeout_at(due, self.answers.recv())
            .await
            .context("the host encoder did not answer")?
            .context("the host encoder is gone")??;
        self.asked.pop_front();
        Ok((texture, answer))
    }
}

// Separate task so cancelling `answer()` cannot leave a length-prefixed frame half-read.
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
    let gone = "the host encoder is gone";
    let length = socket.read_u32().await.context(gone)? as usize;
    ensure!(length <= LARGEST_FRAME, "a frame of {length} bytes");
    let mut data = vec![0; length];
    socket.read_exact(&mut data).await.context(gone)?;
    Ok(data)
}

fn is_keyframe(data: &[u8]) -> anyhow::Result<bool> {
    data.windows(4)
        .find_map(|unit| match unit {
            [0, 0, 1, header] => match header & 31 {
                5 => Some(true),
                1..=4 => Some(false),
                _ => None,
            },
            _ => None,
        })
        .context("the host frame has no picture")
}
