//! The session's files as the browser makes and takes them: what it downloads, in
//! `downloads` of the session's files, and what is put there for it to take, in `uploads`.

use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::json;
use tokio::sync::watch;

use crate::{
    beneath::Beneath,
    native::{Browser, Saved},
};

pub const DOWNLOADS: &str = "downloads";
pub const UPLOADS: &str = "uploads";

/// How many downloads are told of; the oldest go first.
const KEPT: usize = 100;
/// The least time between two tellings of downloads that only got further.
const TOLD_APART: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Progress {
    Running,
    Done,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Download {
    pub id: String,
    /// The file's name in `downloads`: the one the page suggested until the browser has
    /// saved it, which may be under another.
    pub name: String,
    pub url: String,
    pub received: u64,
    /// None while the page does not say.
    pub total: Option<u64>,
    pub state: Progress,
}

/// Where a file named `name` is in a directory of the session's files, if it is a name: one
/// that is no path and that no listing hides.
pub fn named(directory: &Path, name: &str) -> Option<PathBuf> {
    let plain = Path::new(name).file_name().and_then(|plain| plain.to_str()) == Some(name);
    (plain && !name.starts_with('.') && name.len() <= 255).then(|| directory.join(name))
}

/// What the browser downloads, as it goes, and what removes one of the files it saved.
#[derive(Clone)]
pub struct Downloads {
    told: Arc<watch::Sender<Vec<Download>>>,
    /// The session's files.
    files: PathBuf,
    /// Whether the session has downloads, which its callers fetch.
    allowed: bool,
}

/// Why a download's file is not deleted.
#[derive(Debug)]
pub enum Kept {
    /// No file of the downloads is named so.
    NoName,
    /// The browser is still saving it.
    Running,
    Missing,
    Failed(std::io::Error),
}

impl std::fmt::Display for Kept {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoName => f.write_str("that is no download's name"),
            Self::Running => f.write_str("that download is still running"),
            Self::Missing => f.write_str("no such download"),
            Self::Failed(err) => write!(f, "{err}"),
        }
    }
}

impl Downloads {
    pub fn subscribe(&self) -> watch::Receiver<Vec<Download>> {
        self.told.subscribe()
    }

    pub fn borrow(&self) -> watch::Ref<'_, Vec<Download>> {
        self.told.borrow()
    }

    pub fn allowed(&self) -> bool {
        self.allowed
    }

    /// Whether the browser is still saving a download as `name`.
    fn running(&self, name: &str) -> bool {
        self.told
            .borrow()
            .iter()
            .any(|download| download.name == name && download.state == Progress::Running)
    }

    /// Saves `bytes` among the downloads as `name`, in place of a file of that name. One the
    /// browser is still saving is left to it.
    pub fn save(&self, name: &str, bytes: &[u8]) -> Result<(), Kept> {
        named(&self.files.join(DOWNLOADS), name).ok_or(Kept::NoName)?;
        if self.running(name) {
            return Err(Kept::Running);
        }
        Beneath::open(&self.files)
            .and_then(|files| files.directory(Path::new(DOWNLOADS)))
            .and_then(|downloads| downloads.create(name))
            .and_then(|mut file| file.write_all(bytes))
            .map_err(Kept::Failed)
    }

    /// Deletes the file `name` of the downloads, and what tells of the download it came of.
    /// One the browser is still saving is left to it.
    pub fn delete(&self, name: &str) -> Result<(), Kept> {
        named(&self.files.join(DOWNLOADS), name).ok_or(Kept::NoName)?;
        if self.running(name) {
            return Err(Kept::Running);
        }
        let removed = Beneath::open(&self.files)
            .and_then(|files| files.directory(Path::new(DOWNLOADS)))
            .and_then(|downloads| downloads.remove(name));
        match removed {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Err(Kept::Missing),
            Err(err) => return Err(Kept::Failed(err)),
        }
        self.told.send_if_modified(|list| {
            let before = list.len();
            list.retain(|download| download.name != name);
            list.len() != before
        });
        Ok(())
    }
}

/// Has the browser save what it downloads into the session's files without asking, and
/// follows what it downloads.
pub async fn follow_downloads(
    notices: crate::events::Events,
    browser: Browser,
    files: &Path,
    allowed: bool,
) -> anyhow::Result<Downloads> {
    let directory = files.join(DOWNLOADS);
    tokio::fs::create_dir_all(&directory).await?;
    let told = Arc::new(watch::Sender::new(Vec::new()));
    let downloads = Downloads {
        told: told.clone(),
        files: files.to_owned(),
        allowed,
    };
    let browser = match browser {
        Browser::Chromium(browser) => browser,
        Browser::Native(native) => {
            if allowed {
                let directory = Beneath::open(files)?.directory(Path::new(DOWNLOADS))?;
                tokio::spawn(follow_files(native.downloads(), directory, told, notices));
            }
            return Ok(downloads);
        }
    };
    let mut events = browser.events();
    let behavior = if allowed {
        json!({ "behavior": "allow", "downloadPath": directory, "eventsEnabled": true })
    } else {
        json!({ "behavior": "deny" })
    };
    browser
        .call("Browser.setDownloadBehavior", behavior)
        .await?;
    tokio::spawn(async move {
        let mut last = Instant::now();
        while let Some(event) = events.next().await {
            // The list stays empty, and is still someone's to wait on.
            if !allowed {
                continue;
            }
            let id = event.params["guid"].as_str().unwrap_or_default();
            // What only got further is kept, and told no sooner than a while after the last.
            let changed = told.send_if_modified(|list| match event.method.as_str() {
                "Browser.downloadWillBegin" => {
                    if list.len() == KEPT {
                        list.remove(0);
                    }
                    let text = |field: &str| event.params[field].as_str().unwrap_or_default();
                    list.push(Download {
                        id: id.to_owned(),
                        name: text("suggestedFilename").to_owned(),
                        url: text("url").to_owned(),
                        received: 0,
                        total: None,
                        state: Progress::Running,
                    });
                    true
                }
                "Browser.downloadProgress" => {
                    let Some(download) = list.iter_mut().find(|download| download.id == id) else {
                        return false;
                    };
                    let bytes = |field: &str| event.params[field].as_f64().unwrap_or(0.0) as u64;
                    download.received = bytes("receivedBytes");
                    download.total = Some(bytes("totalBytes")).filter(|total| *total > 0);
                    let previous = download.state;
                    download.state = match event.params["state"].as_str() {
                        Some("completed") => Progress::Done,
                        Some("canceled") => Progress::Failed,
                        _ => Progress::Running,
                    };
                    if previous == Progress::Running && download.state == Progress::Done {
                        notices.downloaded();
                    }
                    let saved = event.params["filePath"].as_str().map(Path::new);
                    if let Some(name) = saved.and_then(|saved| saved.file_name()?.to_str()) {
                        name.clone_into(&mut download.name);
                    }
                    download.state != Progress::Running || last.elapsed() >= TOLD_APART
                }
                _ => false,
            });
            if changed {
                last = Instant::now();
            }
        }
    });
    Ok(downloads)
}

async fn follow_files(
    mut saved: tokio::sync::broadcast::Receiver<Saved>,
    directory: Beneath,
    told: Arc<watch::Sender<Vec<Download>>>,
    notices: crate::events::Events,
) {
    use tokio::sync::broadcast::error::RecvError;
    loop {
        let file = match saved.recv().await {
            Ok(file) => file,
            Err(RecvError::Lagged(_)) => continue,
            Err(RecvError::Closed) => return,
        };
        let Some(name) = file.filepath.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Ok(metadata) = directory
            .file(Path::new(name))
            .and_then(|file| file.metadata())
        else {
            continue;
        };
        told.send_modify(|list| {
            list.retain(|d| d.name != name);
            if list.len() == KEPT {
                list.remove(0);
            }
            list.push(Download {
                id: uuid::Uuid::new_v4().to_string(),
                name: name.to_owned(),
                url: file.url,
                received: metadata.len(),
                total: Some(metadata.len()),
                state: Progress::Done,
            });
        });
        notices.downloaded();
    }
}
