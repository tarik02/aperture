//! Typed configuration passed from the VM host launcher to the guest on a dedicated read-only disk.

use std::{fmt, io::Read, net::SocketAddrV4};

use anyhow::ensure;
use serde::{Deserialize, Serialize};

pub const DISK_BYTES: usize = 4096;

/// Credential redacted from `Debug` output.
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
    pub token: Secret,
    pub host_video: Option<HostVideo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostVideo {
    pub address: SocketAddrV4,
    pub encoder_key: Secret,
    pub texture_key: Secret,
}

impl Config {
    pub fn to_disk(&self) -> anyhow::Result<Vec<u8>> {
        let mut disk = serde_json::to_vec(self)?;
        ensure!(
            disk.len() <= DISK_BYTES,
            "the VM configuration exceeds {DISK_BYTES} bytes"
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
