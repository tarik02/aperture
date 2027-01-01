//! The host kit and Linux guest are built separately, but always use the same release.
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};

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
                .trim()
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
    let (kit, guest) = tokio::select! {
        result = install(platform, asked) => result?,
        () = super::interrupted() => return Ok(ExitCode::SUCCESS),
    };
    run.host_encode = true;
    run.gpu_frames = true;
    vm::run(&kit, &guest, &run).await
}

async fn install(platform: &str, asked: &str) -> anyhow::Result<(PathBuf, vm::Guest)> {
    let mut cache = dirs::cache_dir()
        .context("no user cache directory")?
        .join("aperture/gpu");
    let mut client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(120))
        .user_agent(concat!("aperture/", env!("CARGO_PKG_VERSION")));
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
    let base = format!("{releases}/v{version}");
    let root = cache.join(platform);
    let releases = root.join("releases");
    let mut create = fs::DirBuilder::new();
    create.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut create, 0o700);
    create.create(&releases)?;

    let index = releases.join(format!("v{version}"));
    let _lock = install_lock(&releases.join(format!(".v{version}.lock"))).await?;
    let (sums, cached) = match fs::read_to_string(&index) {
        Ok(sums) => (sums, true),
        Err(err) if err.kind() == ErrorKind::NotFound => {
            let sums = aperture_release::checksums(&client, &base).await.context(
                "cannot fetch GPU release; use a trusted APERTURE_GPU_RELEASES mirror or a local --vm kit",
            )?;
            (sums, false)
        }
        Err(err) => return Err(err).with_context(|| format!("cannot read {}", index.display())),
    };
    let linux = format!("linux-{}", aperture_release::arch()?);
    let objects = root.join("objects");
    let layer = |component: &str, target: &str| -> anyhow::Result<_> {
        let name = format!("aperture-vm-{component}-{version}-{target}.tar.zst");
        let digest = aperture_release::checksum(&sums, &name)
            .context("use a release with GPU runtime files or a local --vm kit")?;
        Ok((name, digest))
    };
    let host = layer("host", platform)?;
    let boot = layer("boot", &linux)?;
    let session = layer("session", &linux)?;
    let mesa = layer("mesa", &linux)?;
    let runner = layer("runner", &linux)?;

    let host_files: &[&str] = if cfg!(windows) {
        &[
            "bin/qemu-system-x86_64.exe",
            "bin/libvirglrenderer-1.dll",
            "host-encoder.exe",
        ]
    } else {
        &["bridge/qemu-system-aarch64", "kosmic.json"]
    };
    let layers: [(_, &[&str]); 5] = [
        (&host, host_files),
        (&boot, &["kernel", "initrd"]),
        (&session, &["session.sqfs"]),
        (&mesa, &["mesa.sqfs"]),
        (&runner, &["runner.sqfs"]),
    ];
    for ((name, digest), required) in layers {
        let into = objects.join(digest);
        if !into.is_dir() {
            eprintln!("Installing {name}…");
            aperture_release::unpack_verified(&client, &base, name, digest, &into)
                .await
                .with_context(|| format!("cannot install {name}"))?;
        }
        for file in required {
            let path = into.join(file);
            ensure!(
                path.metadata().is_ok_and(|m| m.is_file() && m.len() > 0),
                "incomplete GPU runtime: missing or empty {}; stop all sessions and clear {} before reinstalling",
                path.display(),
                root.display()
            );
        }
    }
    if !cached {
        let temp = index.with_file_name(format!(".{}.tmp", uuid::Uuid::new_v4()));
        if let Err(err) = fs::write(&temp, &sums).and_then(|()| fs::rename(&temp, &index)) {
            let _ = fs::remove_file(temp);
            return Err(err).with_context(|| format!("cannot save {}", index.display()));
        }
    }
    Ok((
        objects.join(host.1),
        vm::Guest {
            boot: objects.join(boot.1),
            session: objects.join(session.1).join("session.sqfs"),
            mesa: objects.join(mesa.1).join("mesa.sqfs"),
            runner: Some(objects.join(runner.1).join("runner.sqfs")),
        },
    ))
}

/// One installer per release. Waiting must remain interruptible on Ctrl+C.
async fn install_lock(path: &Path) -> anyhow::Result<fs::File> {
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)?;
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(fs::TryLockError::WouldBlock) => {
                tokio::time::sleep(Duration::from_millis(100)).await
            }
            Err(fs::TryLockError::Error(err)) => return Err(err.into()),
        }
    }
}
