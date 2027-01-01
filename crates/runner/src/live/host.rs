//! Optional H.264 offload to the VM's local launcher. APM2 and APG2 permit two in-flight requests per stream.
use std::{
    fs::File,
    io::{Read, Seek, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::{Duration, Instant},
};

use anyhow::{Context, ensure};
use aperture_compositor::Frame;
use tokio::sync::{Semaphore, SemaphorePermit, oneshot};
use tracing::info;

use super::encode::Quality;

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_FRAME: usize = 16 << 20;

pub(super) enum Response {
    Frame(Vec<u8>, bool),
    Stale { force: bool },
}

pub(super) type Reply = oneshot::Receiver<anyhow::Result<Response>>;

pub(super) enum Encoded {
    Ready(Vec<u8>, bool),
    Pending(Reply),
    Stale,
}

const SLOT: u64 = 32 << 20;

type ReadRequest = (bool, oneshot::Sender<anyhow::Result<Response>>);
type Reader = std::sync::mpsc::SyncSender<ReadRequest>;

// A reader independent of the submitter: the last frame of an idle window
// arrives without the next submission. All reads are in submission order.
fn read_replies(mut socket: TcpStream, texture: bool) -> Reader {
    let (tx, rx) = std::sync::mpsc::sync_channel::<ReadRequest>(2);
    tokio::task::spawn_blocking(move || {
        let mut missed = 0;
        let mut need_idr = false;
        for (force, reply) in rx {
            let response = read_length(&mut socket).and_then(|length| {
                if texture && length == 0 {
                    missed += 1;
                    ensure!(missed < 8, "host missed eight textures in succession");
                    need_idr |= force;
                    return Ok(Response::Stale { force: need_idr });
                }
                missed = 0;
                let (data, idr) = read_frame(&mut socket, length, force)?;
                // A delta may already be in flight when the preceding IDR went stale.
                if need_idr && !idr {
                    return Ok(Response::Stale { force: true });
                }
                need_idr = false;
                Ok(Response::Frame(data, idr))
            });
            let failed = response.is_err();
            if reply.send(response).is_err() || failed {
                break;
            }
        }
    });
    tx
}

fn read_length(socket: &mut TcpStream) -> anyhow::Result<usize> {
    let mut length = [0; 4];
    socket.read_exact(&mut length)?;
    Ok(u32::from_be_bytes(length) as usize)
}

fn read_frame(
    socket: &mut TcpStream,
    length: usize,
    force: bool,
) -> anyhow::Result<(Vec<u8>, bool)> {
    ensure!(
        (5..=MAX_FRAME).contains(&length),
        "bad host H.264 frame size"
    );
    let mut data = vec![0; length];
    socket.read_exact(&mut data)?;
    let slice = data
        .windows(4)
        .find(|unit| unit[..3] == [0, 0, 1] && matches!(unit[3] & 31, 1..=5))
        .context("host H.264 frame has no slice")?;
    let idr = slice[3] & 31 == 5;
    ensure!(!force || idr, "host encoder missed requested IDR");
    Ok((data, idr))
}

enum Transport {
    Tcp,
    Shared(File, Option<Reader>),
    Texture(Option<Reader>),
}

#[derive(Default)]
pub(super) struct HostEncoder {
    connection: Option<(TcpStream, Transport)>,
    lane: Option<SemaphorePermit<'static>>,
    missed: u32,
    size: (u32, u32),
    frames: u64,
    elapsed: Duration,
}

impl HostEncoder {
    pub(super) fn configured() -> Option<Self> {
        std::env::var_os("APERTURE_HOST_ENCODER")?;
        let mut host = Self::default();
        host.claim();
        Some(host)
    }

    // Each runner has one lane. A second connection can evict the current
    // stream or block behind it. Use guest encoding until the lane is free.
    pub(super) fn claim(&mut self) -> bool {
        static LANE: Semaphore = Semaphore::const_new(1);
        if self.lane.is_none() {
            self.lane = LANE.try_acquire().ok();
        }
        self.lane.is_some()
    }

    pub(super) fn wants_pixels(&self) -> bool {
        self.lane.is_none() || !Self::uses_textures()
    }

    pub(super) fn uses_textures() -> bool {
        static TEXTURES: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| {
            std::env::var_os("APERTURE_HOST_ENCODER").is_some()
                && std::env::var_os("APERTURE_BRIDGE_KEY").is_some()
        });
        *TEXTURES
    }

    fn connect() -> anyhow::Result<(TcpStream, Transport)> {
        let port = std::env::var("APERTURE_HOST_ENCODER")?.parse()?;
        let address = SocketAddr::from((Ipv4Addr::new(10, 0, 2, 2), port));
        let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(1))?;
        socket.set_nodelay(true)?;
        socket.set_read_timeout(Some(TIMEOUT))?;
        socket.set_write_timeout(Some(TIMEOUT))?;
        let key = std::env::var("APERTURE_ENCODER_KEY")?;
        ensure!(key.len() == 64, "invalid host encoder key");
        socket.write_all(key.as_bytes())?;
        let mut handshake = [0; 4];
        socket.read_exact(&mut handshake)?;
        let transport = match &handshake {
            b"APG1" if Self::uses_textures() => Transport::Texture(None),
            b"APG2" if Self::uses_textures() => {
                Transport::Texture(Some(read_replies(socket.try_clone()?, true)))
            }
            b"APV1" if !Self::uses_textures() => Transport::Tcp,
            b"APM1" | b"APM2" if !Self::uses_textures() => {
                let replies = if &handshake == b"APM2" {
                    ensure!(
                        std::env::var("APERTURE_ENCODER_APM2").as_deref() == Ok("1"),
                        "pipelined frames not enabled"
                    );
                    Some(read_replies(socket.try_clone()?, false))
                } else {
                    None
                };
                let device = std::env::var("APERTURE_FRAME_DEVICE")?;
                Transport::Shared(File::options().write(true).open(device)?, replies)
            }
            _ => anyhow::bail!("host encoder refused connection"),
        };
        Ok((socket, transport))
    }

    pub(super) fn encode(
        &mut self,
        frame: &Frame,
        quality: Quality,
        fps: u32,
        force: bool,
    ) -> anyhow::Result<Option<Encoded>> {
        let start = Instant::now();
        let size = (frame.width & !1, frame.height & !1);
        let (width, height) = size;
        let force = force || self.size != size;
        if self.connection.is_none() {
            self.connection = Some(Self::connect()?);
        }
        let (socket, transport) = self
            .connection
            .as_mut()
            .context("missing encoder connection")?;
        let mut header = [0; 20];
        let kbps = quality.scaled_bitrate(size).unwrap_or(0);
        for (field, value) in header.as_chunks_mut::<4>().0.iter_mut().zip([
            width,
            height,
            fps,
            kbps,
            u32::from(force),
        ]) {
            field.copy_from_slice(&value.to_be_bytes());
        }
        if let Transport::Texture(_) = transport {
            let generation = frame.host_texture.context("no GPU texture for host")?;
            let mut request = [0; 28];
            request[..20].copy_from_slice(&header);
            request[20..].copy_from_slice(&generation.to_be_bytes());
            socket.write_all(&request)?;
        } else {
            let stride = frame.width as usize * 4;
            let pixels = &frame.rgba[..height as usize * stride];
            let write_pixels = |target: &mut dyn Write| -> std::io::Result<()> {
                if width == frame.width {
                    target.write_all(pixels)?;
                } else {
                    for row in pixels.chunks_exact(stride) {
                        target.write_all(&row[..width as usize * 4])?;
                    }
                }
                Ok(())
            };
            if let Transport::Shared(file, replies) = transport {
                ensure!(
                    u64::from(width) * u64::from(height) * 4
                        <= if replies.is_some() { SLOT } else { 2 * SLOT },
                    "frame too large for shared memory"
                );
                file.seek(std::io::SeekFrom::Start(if replies.is_some() {
                    (self.frames % 2) * SLOT
                } else {
                    0
                }))?;
                write_pixels(file)?;
                file.sync_data()?;
                socket.write_all(&header)?;
            } else {
                socket.write_all(&header)?;
                write_pixels(socket)?;
            }
        }
        let reader = match &*transport {
            Transport::Shared(_, reader) | Transport::Texture(reader) => reader.as_ref(),
            Transport::Tcp => None,
        };
        let texture = matches!(&*transport, Transport::Texture(_));
        let encoded = if let Some(reader) = reader {
            let (tx, rx) = oneshot::channel();
            reader
                .send((force, tx))
                .map_err(|_| anyhow::anyhow!("host encoder reader stopped"))?;
            Encoded::Pending(rx)
        } else {
            let length = read_length(socket)?;
            if length == 0 && texture {
                self.missed += 1;
                ensure!(self.missed < 8, "host missed eight textures in succession");
                return Ok(Some(Encoded::Stale));
            }
            self.missed = 0;
            let (data, idr) = read_frame(socket, length, force)?;
            Encoded::Ready(data, idr)
        };
        if self.size != size {
            info!(
                width,
                height,
                fps,
                kbps,
                mapped = matches!(&*transport, Transport::Shared(..)),
                texture,
                slots = if reader.is_some() { 2 } else { 1 },
                "encoding H.264 on host"
            );
            self.size = size;
        }
        self.frames += 1;
        if reader.is_some() {
            return Ok(Some(encoded));
        }
        self.elapsed += start.elapsed();
        if self.frames.is_multiple_of(60) {
            info!(
                frames = self.frames,
                mean_us = self.elapsed.as_micros() as u64 / self.frames,
                "host encode round trip"
            );
        }
        Ok(Some(encoded))
    }
}
