//! Installs versioned VM host and guest layers from GitHub Releases or a mirror.

use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, bail, ensure};
use sha2::{Digest, Sha256};
use url::Url;

use super::vm;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Platform {
    WindowsAmd64,
    DarwinArm64,
}

impl Platform {
    pub(super) async fn current() -> anyhow::Result<Self> {
        match (std::env::consts::OS, std::env::consts::ARCH) {
            ("windows", "x86_64") => Ok(Self::WindowsAmd64),
            ("macos", "aarch64") => {
                check_macos_version().await?;
                Ok(Self::DarwinArm64)
            }
            ("linux", _) => bail!(
                "--vm downloads a VM runtime only on Windows x64 and Apple Silicon; on Linux, use `aperture run` (or `aperture run --gpu` for a container), or pass --vm-files DIR for local VM files"
            ),
            _ => bail!("--vm requires Windows x64 or Apple Silicon (macOS 27 or later)"),
        }
    }

    fn host_target(self) -> &'static str {
        match self {
            Self::WindowsAmd64 => "windows-amd64",
            Self::DarwinArm64 => "darwin-arm64",
        }
    }

    fn guest_target(self) -> &'static str {
        match self {
            Self::WindowsAmd64 => "linux-amd64",
            Self::DarwinArm64 => "linux-arm64",
        }
    }

    fn host_files(self) -> &'static [&'static str] {
        match self {
            Self::WindowsAmd64 => &[
                "bin/qemu-system-x86_64.exe",
                "bin/libvirglrenderer-1.dll",
                "host-encoder.exe",
            ],
            Self::DarwinArm64 => &["bridge/qemu-system-aarch64", "kosmic.json"],
        }
    }

    fn layers(self, version: &str) -> [Layer; 5] {
        let host = self.host_target();
        let guest = self.guest_target();
        [
            Layer::new("host", version, host, self.host_files()),
            Layer::new("boot", version, guest, &["kernel", "initrd"]),
            Layer::new("session", version, guest, &["session.sqfs"]),
            Layer::new("mesa", version, guest, &["mesa.sqfs"]),
            Layer::new("runner", version, guest, &["runner.sqfs"]),
        ]
    }
}

pub(super) async fn check_macos_version() -> anyhow::Result<()> {
    let output = tokio::process::Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .await
        .context("cannot determine macOS version")?;
    let version = std::str::from_utf8(&output.stdout)?.trim();
    let major = version
        .split('.')
        .next()
        .and_then(|part| part.parse::<u32>().ok());
    ensure!(
        output.status.success() && major.is_some_and(|v| v >= 27),
        "--vm on Apple Silicon requires macOS 27 or later (this Mac is running macOS {version})"
    );
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ReleaseSource {
    Github,
    Mirror { base: String, local_http: bool },
}

impl ReleaseSource {
    pub(super) fn from_env() -> anyhow::Result<Self> {
        match std::env::var_os("APERTURE_VM_RELEASES") {
            Some(value) => Self::parse_mirror(
                value
                    .to_str()
                    .context("APERTURE_VM_RELEASES is not valid UTF-8")?,
            ),
            None => Ok(Self::Github),
        }
    }

    pub(super) fn parse_mirror(raw: &str) -> anyhow::Result<Self> {
        let mirror = Url::parse(raw).context("invalid APERTURE_VM_RELEASES URL")?;
        let local_http = matches!(mirror.host(), Some(url::Host::Ipv4(ip)) if ip.is_loopback());
        ensure!(
            mirror.host().is_some()
                && (mirror.scheme() == "https" || (local_http && mirror.scheme() == "http"))
                && mirror.username().is_empty()
                && mirror.password().is_none()
                && mirror.query().is_none()
                && mirror.fragment().is_none(),
            "APERTURE_VM_RELEASES must be an HTTPS URL or a loopback HTTP URL without credentials, query, or fragment"
        );
        Ok(Self::Mirror {
            base: mirror.as_str().trim_end_matches('/').to_owned(),
            local_http,
        })
    }

    fn http_client(&self) -> anyhow::Result<reqwest::Client> {
        let mut builder = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(120))
            .user_agent(concat!("aperture/", env!("CARGO_PKG_VERSION")));
        builder = match self {
            Self::Mirror {
                local_http: true, ..
            } => builder
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none()),
            Self::Github
            | Self::Mirror {
                local_http: false, ..
            } => builder.https_only(true),
        };
        Ok(builder.build()?)
    }

    fn cache_root(&self, cache_base: &Path, platform: Platform) -> PathBuf {
        let mut root = cache_base.to_path_buf();
        if let Self::Mirror { base, .. } = self {
            root.push(data_encoding::HEXLOWER.encode(&Sha256::digest(base)));
        }
        root.join(platform.host_target())
    }

    async fn resolve_version(
        &self,
        client: &reqwest::Client,
        asked: &str,
    ) -> anyhow::Result<String> {
        if matches!(self, Self::Mirror { .. }) {
            ensure!(
                asked != "nightly",
                "specify an exact --runner-version with APERTURE_VM_RELEASES"
            );
        }
        aperture_release::resolve(client, asked).await
    }

    fn release_url(&self, version: &str) -> String {
        match self {
            Self::Github => format!(
                "https://github.com/{}/releases/download/v{version}",
                aperture_release::REPOSITORY
            ),
            Self::Mirror { base, .. } => format!("{base}/v{version}"),
        }
    }

    fn missing_release_message(&self, version: &str, base: &str) -> String {
        match self {
            Self::Github => format!(
                "release v{version} has no VM files yet; set APERTURE_VM_RELEASES to a mirror URL or pass --vm-files DIR"
            ),
            Self::Mirror { .. } => format!("cannot fetch VM release v{version} from {base}"),
        }
    }

    fn missing_layer_message(&self, version: &str, base: &str, name: &str) -> String {
        match self {
            Self::Github => format!(
                "release v{version} has no VM files yet; set APERTURE_VM_RELEASES to a mirror URL or pass --vm-files DIR"
            ),
            Self::Mirror { .. } => format!("VM release v{version} at {base} is missing {name}"),
        }
    }
}

struct Layer {
    name: String,
    required_files: &'static [&'static str],
}

impl Layer {
    fn new(
        component: &str,
        version: &str,
        target: &str,
        required_files: &'static [&'static str],
    ) -> Self {
        Self {
            name: format!("aperture-vm-{component}-{version}-{target}.tar.zst"),
            required_files,
        }
    }
}

struct ReleaseCache {
    root: PathBuf,
}

impl ReleaseCache {
    fn open(root: PathBuf) -> anyhow::Result<Self> {
        let mut create = fs::DirBuilder::new();
        create.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut create, 0o700);
        create.create(root.join("releases"))?;
        Ok(Self { root })
    }

    /// One installer per release; polling keeps waiting interruptible by Ctrl-C.
    async fn lock(&self, version: &str) -> anyhow::Result<fs::File> {
        let path = self.root.join("releases").join(format!(".v{version}.lock"));
        let lock = fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?;
        loop {
            match lock.try_lock() {
                Ok(()) => return Ok(lock),
                Err(fs::TryLockError::WouldBlock) => {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                Err(fs::TryLockError::Error(err)) => return Err(err.into()),
            }
        }
    }

    fn index_path(&self, version: &str) -> PathBuf {
        self.root.join("releases").join(format!("v{version}"))
    }

    async fn checksums(
        &self,
        client: &reqwest::Client,
        source: &ReleaseSource,
        version: &str,
        base_url: &str,
    ) -> anyhow::Result<(String, bool)> {
        let index = self.index_path(version);
        match fs::read_to_string(&index) {
            Ok(sums) => Ok((sums, true)),
            Err(err) if err.kind() == ErrorKind::NotFound => {
                let sums = aperture_release::checksums(client, base_url)
                    .await
                    .with_context(|| source.missing_release_message(version, base_url))?;
                Ok((sums, false))
            }
            Err(err) => Err(err).with_context(|| format!("cannot read {}", index.display())),
        }
    }

    fn save_checksums(&self, version: &str, sums: &str) -> anyhow::Result<()> {
        let index = self.index_path(version);
        let temp = index.with_file_name(format!(".{}.tmp", uuid::Uuid::new_v4()));
        if let Err(err) = fs::write(&temp, sums).and_then(|()| fs::rename(&temp, &index)) {
            let _ = fs::remove_file(temp);
            return Err(err).with_context(|| format!("cannot save {}", index.display()));
        }
        Ok(())
    }

    async fn ensure_layer(
        &self,
        client: &reqwest::Client,
        base_url: &str,
        layer: &Layer,
        digest: &str,
    ) -> anyhow::Result<PathBuf> {
        let into = self.root.join("objects").join(digest);
        if !into.is_dir() {
            eprintln!("Installing {}…", layer.name);
            aperture_release::unpack_verified(client, base_url, &layer.name, digest, &into)
                .await
                .with_context(|| format!("cannot install {}", layer.name))?;
        }
        for file in layer.required_files {
            let path = into.join(file);
            ensure!(
                path.metadata()
                    .is_ok_and(|meta| meta.is_file() && meta.len() > 0),
                "incomplete VM runtime: missing or empty {}; stop all VMs and clear {} before reinstalling",
                path.display(),
                self.root.display()
            );
        }
        Ok(into)
    }
}

pub(super) struct InstalledRelease {
    pub kit: PathBuf,
    pub guest: vm::Guest,
}

pub(super) async fn install(asked: &str) -> anyhow::Result<InstalledRelease> {
    let platform = Platform::current().await?;
    let source = ReleaseSource::from_env()?;
    let cache_base = dirs::cache_dir()
        .context("no user cache directory")?
        .join("aperture/gpu");
    install_from(&source, platform, &cache_base, asked).await
}

pub(super) async fn install_from(
    source: &ReleaseSource,
    platform: Platform,
    cache_base: &Path,
    asked: &str,
) -> anyhow::Result<InstalledRelease> {
    let client = source.http_client()?;
    let version = source.resolve_version(&client, asked).await?;
    let base_url = source.release_url(&version);
    let cache = ReleaseCache::open(source.cache_root(cache_base, platform))?;
    let _lock = cache.lock(&version).await?;
    let (sums, cached) = cache
        .checksums(&client, source, &version, &base_url)
        .await?;

    let layers = platform.layers(&version);
    let mut dirs = Vec::with_capacity(layers.len());
    for layer in &layers {
        let digest = aperture_release::checksum(&sums, &layer.name)
            .with_context(|| source.missing_layer_message(&version, &base_url, &layer.name))?;
        dirs.push(
            cache
                .ensure_layer(&client, &base_url, layer, &digest)
                .await?,
        );
    }
    if !cached {
        cache.save_checksums(&version, &sums)?;
    }

    let [kit, boot, session, mesa, runner]: [PathBuf; 5] =
        dirs.try_into().expect("platform defines five layers");
    Ok(InstalledRelease {
        kit,
        guest: vm::Guest {
            boot,
            session: session.join("session.sqfs"),
            mesa: mesa.join("mesa.sqfs"),
            runner: Some(runner.join("runner.sqfs")),
        },
    })
}
