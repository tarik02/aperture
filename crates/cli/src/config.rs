//! What `aperture login` keeps: the control plane's address and a token of it.

use std::{fs, io::Write, path::PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct Config {
    pub url: String,
    pub token: String,
    /// What renews `token` when it was given by a login in the browser: such a token runs
    /// out within the hour. None for an API token, which lasts as long as it was made to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grant: Option<Grant>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Grant {
    pub client_id: String,
    pub token_endpoint: String,
    pub revocation_endpoint: String,
    pub refresh_token: String,
    /// When `token` runs out, in seconds since the Unix epoch.
    pub expires_at: u64,
}

fn path() -> anyhow::Result<PathBuf> {
    let dir = dirs::config_dir().context("this system has no configuration directory")?;
    Ok(dir.join("aperture").join("config.json"))
}

/// What is kept in the file alone; none before a login.
pub fn kept() -> anyhow::Result<Option<Config>> {
    let path = path()?;
    match fs::read(&path) {
        Ok(read) => {
            Ok(Some(serde_json::from_slice(&read).with_context(|| {
                format!("failed to read {}", path.display())
            })?))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err).with_context(|| format!("failed to read {}", path.display())),
    }
}

/// What is kept, with `APERTURE_URL` and `APERTURE_TOKEN` over it.
pub fn read() -> anyhow::Result<Config> {
    let kept = kept()?;
    let told = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    let url = told("APERTURE_URL")
        .map(|url| url.trim_end_matches('/').to_owned())
        .or_else(|| kept.as_ref().map(|kept| kept.url.clone()));
    let Some(url) = url else {
        anyhow::bail!("not logged in: run `aperture login <url>`");
    };
    if let Some(token) = told("APERTURE_TOKEN") {
        return Ok(Config {
            url,
            token,
            grant: None,
        });
    }
    match kept {
        Some(kept) if kept.url == url => Ok(kept),
        // The token kept is the other control plane's; a grant of it renews nothing here.
        Some(kept) => Ok(Config {
            url,
            token: kept.token,
            grant: None,
        }),
        None => anyhow::bail!("not logged in: run `aperture login <url>`"),
    }
}

/// Keeps `config`, readable by this user alone. Gives where.
pub fn write(config: &Config) -> anyhow::Result<PathBuf> {
    let path = path()?;
    let dir = path.parent().expect("the file is in a directory");
    fs::create_dir_all(dir).with_context(|| format!("failed to make {}", dir.display()))?;
    let mut making = path.as_os_str().to_owned();
    making.push(format!(".{}", std::process::id()));
    let making = PathBuf::from(making);
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options
        .open(&making)
        .and_then(|mut file| file.write_all(&serde_json::to_vec_pretty(config)?))
        .and_then(|()| fs::rename(&making, &path));
    if let Err(err) = written {
        let _ = fs::remove_file(&making);
        return Err(err).with_context(|| format!("failed to write {}", path.display()));
    }
    Ok(path)
}
