//! What a local VM's launcher tells its guest. It is on a read-only disk of its own.

use std::{fmt, io::Read, net::SocketAddrV4};

use anyhow::ensure;
use serde::{Deserialize, Serialize};

/// The size of the disk, which is padded with zeros.
pub const DISK_BYTES: usize = 4096;

/// A credential. Its value is left out of debug output.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: String) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Secret(…)")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    /// The executor's bearer token.
    pub token: Secret,
    /// Without it the guest encodes its video itself.
    pub host_video: Option<HostVideo>,
}

/// The host's encoder, which takes frames as textures the guest drew on the host's GPU.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostVideo {
    /// Where the guest reaches the encoder.
    pub address: SocketAddrV4,
    /// Opens a connection to the encoder.
    pub encoder_key: Secret,
    /// Marks a texture as one of the compositor's.
    pub texture_key: Secret,
}

impl Config {
    pub fn to_disk(&self) -> anyhow::Result<Vec<u8>> {
        let mut disk = serde_json::to_vec(self)?;
        ensure!(
            disk.len() <= DISK_BYTES,
            "the VM's configuration is too large"
        );
        disk.resize(DISK_BYTES, 0);
        Ok(disk)
    }

    pub fn from_disk(disk: impl Read) -> anyhow::Result<Self> {
        let mut content = Vec::new();
        disk.take(DISK_BYTES as u64).read_to_end(&mut content)?;
        let end = content
            .iter()
            .rposition(|&byte| byte != 0)
            .map_or(0, |last| last + 1);
        Ok(serde_json::from_slice(&content[..end])?)
    }
}
