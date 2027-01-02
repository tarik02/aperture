use std::{
    fs::{self, File, TryLockError},
    path::{Path, PathBuf},
};

use anyhow::Context;
use tracing::warn;

use super::host;

const IN_USE: &str = "in-use";

pub(super) struct RunDir {
    path: PathBuf,
    _in_use: File,
}

impl RunDir {
    pub(super) fn create() -> anyhow::Result<Self> {
        let runs = dirs::cache_dir()
            .context("no user cache directory")?
            .join("aperture/gpu/runs");
        Self::create_in(&runs)
    }

    pub(super) fn create_in(runs: &Path) -> anyhow::Result<Self> {
        fs::create_dir_all(runs)?;
        // Serialize creation so a new directory is locked before another run sweeps.
        let making = File::create(runs.join(".lock"))?;
        making.lock()?;
        remove_abandoned(runs)?;
        let path = runs.join(uuid::Uuid::new_v4().simple().to_string());
        host::create_private_dir(&path)
            .with_context(|| format!("failed to make {}", path.display()))?;
        let in_use = File::create(path.join(IN_USE))?;
        in_use.lock()?;
        Ok(Self {
            path,
            _in_use: in_use,
        })
    }

    pub(super) fn path(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }

    pub(super) fn write(&self, name: &str, content: &[u8]) -> anyhow::Result<()> {
        let path = self.path(name);
        fs::write(&path, content).with_context(|| format!("failed to write {}", path.display()))
    }
}

impl Drop for RunDir {
    fn drop(&mut self) {
        if let Err(err) = fs::remove_dir_all(&self.path) {
            warn!(path = %self.path.display(), "remove this private directory manually: {err}");
        }
    }
}

fn remove_abandoned(runs: &Path) -> std::io::Result<()> {
    for entry in fs::read_dir(runs)? {
        let path = entry?.path();
        if !path.is_dir() {
            continue;
        }
        let in_use = File::open(path.join(IN_USE))
            .is_ok_and(|file| matches!(file.try_lock(), Err(TryLockError::WouldBlock)));
        if !in_use
            && let Err(err) = fs::remove_dir_all(&path)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            warn!(path = %path.display(), "a killed run left this directory behind: {err}");
        }
    }
    Ok(())
}
