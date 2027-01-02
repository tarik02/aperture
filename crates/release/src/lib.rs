//! The files a release of Aperture publishes beside its images, and fetching them: each is
//! checked against the release's `SHA256SUMS` before it is used, and a `.tar.zst` is
//! unpacked where it is kept from then on.

use std::{
    fs,
    io::{ErrorKind, Seek, Write},
    path::{Path, PathBuf},
};

use anyhow::{Context, bail, ensure};
use reqwest::Client;
use sha2::{Digest, Sha256};
use tracing::info;

pub const REPOSITORY: &str = "tarik02/aperture";

/// The version this was built as, which is the release the other files of it are in.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The machine's architecture as the release's files name it.
pub fn arch() -> anyhow::Result<&'static str> {
    match std::env::consts::ARCH {
        "x86_64" => Ok("amd64"),
        "aarch64" => Ok("arm64"),
        other => bail!("no release is built for {other}"),
    }
}

/// Where what is fetched is kept: `$XDG_CACHE_HOME/aperture`, or `~/.cache/aperture`.
pub fn cache_dir() -> anyhow::Result<PathBuf> {
    let home = || std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache"));
    let cache = std::env::var_os("XDG_CACHE_HOME")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(home)
        .context("neither XDG_CACHE_HOME nor HOME is set")?;
    Ok(cache.join("aperture"))
}

/// A client GitHub answers: its API refuses a request that names no agent.
pub fn client() -> reqwest::Result<Client> {
    Client::builder()
        .user_agent(concat!("aperture/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// The version `asked` stands for: `nightly` is the newest nightly's, any other is itself.
pub async fn resolve(client: &Client, asked: &str) -> anyhow::Result<String> {
    let version = if asked == "nightly" {
        nightly(client).await?
    } else {
        asked.strip_prefix('v').unwrap_or(asked).to_owned()
    };
    ensure!(
        version.starts_with(|c: char| c.is_ascii_digit())
            && version.len() <= 100
            && !version.ends_with('.')
            && version
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c)),
        "invalid release version"
    );
    Ok(version)
}

async fn nightly(client: &Client) -> anyhow::Result<String> {
    let releases: serde_json::Value = client
        .get(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases?per_page=30"
        ))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let newest = releases.as_array().and_then(|releases| {
        releases.iter().find_map(|release| {
            if release.get("draft").and_then(serde_json::Value::as_bool) == Some(true) {
                return None;
            }
            // Skip nightlies whose build has not finished uploading files yet.
            let has_sums = release
                .get("assets")
                .and_then(serde_json::Value::as_array)
                .is_some_and(|assets| {
                    assets.iter().any(|asset| {
                        asset.get("name").and_then(serde_json::Value::as_str) == Some("SHA256SUMS")
                    })
                });
            if !has_sums {
                return None;
            }
            let tag = release.get("tag_name")?.as_str()?;
            tag.starts_with("v0.0.0-nightly.")
                .then(|| tag[1..].to_owned())
        })
    });
    newest.context("no nightly release found")
}

/// A private staging directory beside the final installation. Never reuse leftovers
/// from a terminated installer, even if the OS has recycled its PID.
struct Staging(PathBuf);

impl Staging {
    fn create(parent: &Path) -> std::io::Result<Self> {
        let mut attempt = 0;
        loop {
            let path = parent.join(format!(".install-{}-{attempt}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(err) if err.kind() == ErrorKind::AlreadyExists => attempt += 1,
                Err(err) => return Err(err),
            }
        }
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Fetches the file `name` of release `version`, and unpacks the `.tar.zst` it is into
/// `into`, unless something is there already. What is there is whole: it is unpacked
/// beside `into` and given its name once it is.
pub async fn unpack(client: &Client, version: &str, name: &str, into: &Path) -> anyhow::Result<()> {
    if into.is_dir() {
        return Ok(());
    }
    let base = format!("https://github.com/{REPOSITORY}/releases/download/v{version}");
    let sums = checksums(client, &base).await?;
    let digest = checksum(&sums, name)?;
    unpack_verified(client, &base, name, &digest, into).await
}

/// Fetch a release's manifest once for all files installed together.
pub async fn checksums(client: &Client, base: &str) -> anyhow::Result<String> {
    let response = client
        .get(format!("{base}/SHA256SUMS"))
        .send()
        .await?
        .error_for_status()
        .with_context(|| format!("release at {base} has no SHA256SUMS"))?;
    ensure!(
        response.status().is_success(),
        "unexpected SHA256SUMS status: {}",
        response.status()
    );
    Ok(response.text().await?)
}

/// The canonical digest can also serve as a directory name in a shared cache.
pub fn checksum(sums: &str, name: &str) -> anyhow::Result<String> {
    let mut entries = sums.lines().filter_map(|line| {
        let (sum, file) = line.split_once(char::is_whitespace)?;
        let file = file.trim_start();
        (file.strip_prefix('*').unwrap_or(file) == name).then_some(sum)
    });
    let digest = entries
        .next()
        .with_context(|| format!("release has no {name}"))?;
    ensure!(entries.next().is_none(), "duplicate SHA-256 for {name}");
    ensure!(
        digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid SHA-256 for {name}"
    );
    Ok(digest.to_ascii_lowercase())
}

/// Install a .tar.zst only after verifying its bytes against a trusted manifest.
pub async fn unpack_verified(
    client: &Client,
    base: &str,
    name: &str,
    expected: &str,
    into: &Path,
) -> anyhow::Result<()> {
    if into.is_dir() {
        return Ok(());
    }
    let parent = into.parent().context("no directory to unpack into")?;
    fs::create_dir_all(parent).with_context(|| format!("failed to make {}", parent.display()))?;
    let mut response = client
        .get(format!("{base}/{name}"))
        .send()
        .await?
        .error_for_status()
        .with_context(|| format!("failed to download {name}"))?;
    ensure!(
        response.status().is_success(),
        "unexpected {name} status: {}",
        response.status()
    );
    info!(
        "downloading {name} ({} MB)",
        response.content_length().unwrap_or(0) / 1_000_000
    );
    let staging = Staging::create(parent)
        .with_context(|| format!("failed to stage {name} in {}", parent.display()))?;
    let mut file = fs::File::options()
        .read(true)
        .write(true)
        .create_new(true)
        .open(staging.0.join("download"))?;
    let mut hasher = Sha256::new();
    while let Some(chunk) = response.chunk().await? {
        hasher.update(&chunk);
        file.write_all(&chunk)?;
    }
    let got = data_encoding::HEXLOWER.encode(&hasher.finalize());
    if got != expected {
        bail!("{name} is not what SHA256SUMS says: {got} instead of {expected}");
    }

    // The blocking task can outlive a cancelled download. Keep its files alive
    // until it finishes, but publish only if the caller is still waiting.
    let staging = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        file.rewind()?;
        let mut archive = tar::Archive::new(zstd::Decoder::new(file)?);
        archive.set_preserve_permissions(true);
        archive.unpack(staging.0.join("contents"))?;
        Ok(staging)
    })
    .await?
    .with_context(|| format!("failed to unpack {name}"))?;
    match fs::rename(staging.0.join("contents"), into) {
        Ok(()) => Ok(()),
        // Another installer published the same object in the meantime.
        Err(_) if into.is_dir() => Ok(()),
        Err(err) => Err(err).with_context(|| format!("failed to move to {}", into.display())),
    }
}
