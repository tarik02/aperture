//! The host kit and Linux guest are built separately, but always use the same release.
use std::{path::PathBuf, process::ExitCode};

use anyhow::{Context, bail, ensure};
use sha2::{Digest, Sha256};
use url::Url;

use super::{Run, vm};
use crate::Engine;

pub(super) async fn launch(mut run: Run) -> anyhow::Result<ExitCode> {
    ensure!(
        matches!(run.engine, None | Some(Engine::Chromium))
            && !run.tunnel
            && run.routes.routes.is_empty()
            && run.features.is_empty()
            && run.data.is_none(),
        "the GPU VM uses Chromium with a temporary profile and fixed features; use --container for custom session options"
    );
    let platform = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "windows-amd64",
        ("macos", "aarch64") => {
            let version = tokio::process::Command::new("/usr/bin/sw_vers")
                .arg("-productVersion")
                .output()
                .await?;
            let major = std::str::from_utf8(&version.stdout)?
                .split('.')
                .next()
                .and_then(|v| v.parse::<u32>().ok());
            ensure!(
                version.status.success() && major.is_some_and(|v| v >= 27),
                "the Apple GPU runtime requires macOS 27 or later"
            );
            "darwin-arm64"
        }
        _ => bail!("the GPU VM requires Windows x64 or Apple Silicon"),
    };
    let asked = run
        .runner_version
        .as_deref()
        .unwrap_or(aperture_release::VERSION);
    let kit = tokio::select! {
        result = install(platform, asked) => result?,
        () = super::interrupted() => return Ok(ExitCode::SUCCESS),
    };
    run.host_encode = true;
    run.gpu_frames = true;
    vm::run(&kit, &run).await
}

async fn install(platform: &str, asked: &str) -> anyhow::Result<PathBuf> {
    let mut cache = dirs::cache_dir()
        .context("no user cache directory")?
        .join("aperture/gpu");
    let mut client =
        reqwest::Client::builder().user_agent(concat!("aperture/", env!("CARGO_PKG_VERSION")));
    let releases = if let Some(value) = std::env::var_os("APERTURE_GPU_RELEASES") {
        let mirror = Url::parse(value.to_str().context("invalid GPU release URL")?)?;
        let local = matches!(mirror.host(), Some(url::Host::Ipv4(ip)) if ip.is_loopback());
        ensure!(
            mirror.host().is_some()
                && (mirror.scheme() == "https" || (local && mirror.scheme() == "http"))
                && mirror.username().is_empty()
                && mirror.password().is_none()
                && mirror.query().is_none()
                && mirror.fragment().is_none(),
            "APERTURE_GPU_RELEASES must be a trusted HTTPS URL or a loopback HTTP URL without credentials, query, or fragment"
        );
        ensure!(
            asked != "nightly",
            "specify an exact --runner-version with APERTURE_GPU_RELEASES"
        );
        if local {
            client = client
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none());
        } else {
            client = client.https_only(true);
        }
        let base = mirror.as_str().trim_end_matches('/');
        cache.push(data_encoding::HEXLOWER.encode(&Sha256::digest(base)));
        base.to_owned()
    } else {
        client = client.https_only(true);
        format!(
            "https://github.com/{}/releases/download",
            aperture_release::REPOSITORY
        )
    };
    let client = client.build()?;
    let version = aperture_release::resolve(&client, asked).await?;
    ensure!(
        version.starts_with(|c: char| c.is_ascii_digit())
            && version.len() <= 100
            && !version.ends_with('.')
            && version
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c)),
        "invalid GPU runtime version"
    );
    let base = format!("{releases}/v{version}");
    let root = cache.join(platform).join(&version);
    let mut create = std::fs::DirBuilder::new();
    create.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut create, 0o700);
    create.create(&root)?;
    let guest = format!("linux-{}", aperture_release::arch()?);
    for (part, target) in [("host", platform), ("guest", &guest)] {
        let name = format!("aperture-vm-{part}-{version}-{target}.tar.zst");
        let into = root.join(part);
        if !into.is_dir() {
            eprintln!("Installing {name}…");
            aperture_release::unpack_from(&client, &base, &name, &into).await
                .with_context(|| format!("cannot install {name}; use a release with GPU runtime files or a local --vm kit"))?;
        }
    }
    Ok(root.join("host"))
}
