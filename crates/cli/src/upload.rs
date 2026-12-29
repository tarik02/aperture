//! Resumable file uploads into a session over tus 1.0 (`POST /uploads`, then `HEAD` and
//! `PATCH` at the upload's URL): survives dropped connections, proxy body limits, and
//! interruptions between runs.

use std::{
    io::{IsTerminal, SeekFrom, Write},
    path::{Path, PathBuf},
    process::ExitCode,
    time::{Duration, UNIX_EPOCH},
};

use anyhow::{Context, bail};
use base64::Engine;
use reqwest::{
    Client, StatusCode,
    header::{self, HeaderMap, HeaderName, HeaderValue},
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt},
};
use tracing::{info, warn};
use url::Url;

use crate::{config, control::Control};

const TUS_VERSION: &str = "1.0.0";
const TUS_RESUMABLE: HeaderName = HeaderName::from_static("tus-resumable");
const UPLOAD_LENGTH: HeaderName = HeaderName::from_static("upload-length");
const UPLOAD_OFFSET: HeaderName = HeaderName::from_static("upload-offset");
const UPLOAD_METADATA: HeaderName = HeaderName::from_static("upload-metadata");

const MIN_CHUNK: usize = 64 * 1024;
const MAX_CHUNK: usize = 512 * 1024 * 1024;

/// Backoff delays before retrying a dropped request or transient server refusal.
const RETRY_DELAYS: &[u64] = &[1, 3, 5, 10, 20, 30, 30, 30, 30];

/// Puts one or more files into a session's uploads, a chunk at a time as tus 1.0 has it.
/// Resumes from where it left off after a drop or interruption.
#[derive(clap::Args)]
#[command(
    override_usage = "aperture upload [OPTIONS] <SESSION> <FILE>...\n       aperture upload --url <URL> [--token <TOKEN>] [OPTIONS] <FILE>..."
)]
pub struct Upload {
    /// The session of the control plane logged in to, or the first file when `--url` is
    /// given.
    #[arg(value_name = "SESSION")]
    first: String,
    /// The files to upload.
    #[arg(value_name = "FILE")]
    rest: Vec<PathBuf>,
    /// A session's own address (`http(s)://…`, optionally with `?token=…` or `/uploads`),
    /// such as that of `aperture run` or `aperture-runner serve`, in place of a session of
    /// the control plane. Or a link to put one file, `…/uploads/<name>?token=…`, as
    /// `sessions.file_link` with `write` makes: the one file goes to `uploads/<name>`, with
    /// no login.
    #[arg(long)]
    url: Option<String>,
    /// The token for `--url`: the session's, a ticket with `uploads:w`, or an API token.
    /// Read from `?token=` in `--url` or `APERTURE_TOKEN` when omitted.
    #[arg(long, hide_env_values = true)]
    token: Option<String>,
    /// The name the file is kept under in the session's uploads. Only with a single file;
    /// defaults to the file's own name.
    #[arg(long)]
    name: Option<String>,
    /// How much of a file goes in one PATCH request, such as `64MiB` or `16MB`.
    #[arg(long, default_value = "64MiB", value_parser = chunk_size)]
    chunk_size: usize,
    /// Start a fresh upload instead of resuming one left incomplete earlier.
    #[arg(long)]
    no_resume: bool,
}

fn chunk_size(said: &str) -> Result<usize, String> {
    let bytes = parse_size::parse_size(said).map_err(|err| format!("{said:?}: {err}"))?;
    let bytes = usize::try_from(bytes).map_err(|_| format!("{said:?} is too large"))?;
    if !(MIN_CHUNK..=MAX_CHUNK).contains(&bytes) {
        return Err("chunk size must be between 64KiB and 512MiB".to_owned());
    }
    Ok(bytes)
}

#[derive(Deserialize)]
struct Uploaded {
    name: String,
}

enum Outcome {
    Done(String),
    Interrupted,
}

enum Attempt<T> {
    Ok(T),
    Retry(anyhow::Error),
    Fatal(anyhow::Error),
    Interrupted,
}

pub async fn run(upload: Upload) -> anyhow::Result<ExitCode> {
    let mut name = upload.name;
    let (uploads_url, token, files) = match upload.url {
        Some(raw) => {
            let Target {
                uploads: uploads_url,
                token: url_token,
                file,
            } = parse_uploads_url(&raw)?;
            if let Some(file) = file {
                anyhow::ensure!(
                    upload.rest.is_empty(),
                    "a link to put a file takes that one file: aperture upload --url <URL> <FILE>"
                );
                anyhow::ensure!(
                    name.as_ref().is_none_or(|name| *name == file),
                    "the link puts the file at uploads/{file}, and takes no other --name"
                );
                name = Some(file);
            }
            let token = upload
                .token
                .or(url_token)
                .or_else(|| {
                    std::env::var("APERTURE_TOKEN")
                        .ok()
                        .filter(|v| !v.is_empty())
                })
                .context("--url takes --token, a ?token= query parameter, or APERTURE_TOKEN")?;
            let files: Vec<PathBuf> = std::iter::once(PathBuf::from(upload.first))
                .chain(upload.rest)
                .collect();
            (uploads_url, token, files)
        }
        None => {
            anyhow::ensure!(
                !upload.rest.is_empty(),
                "pass at least one file to upload: aperture upload <SESSION> <FILE>..."
            );
            let control = Control::new(config::read()?)?;
            let session = control.get(&format!("/sessions/{}", upload.first)).await?;
            let Some(path) = session["path"].as_str() else {
                let state = session["observedState"].as_str().unwrap_or("unknown");
                bail!("session {} is not running (state: {state})", upload.first);
            };
            let uploads_url = parse_uploads_url(&format!("{}{path}", control.url()))?.uploads;
            let token = match upload.token {
                Some(token) => token,
                None => control.token().await?,
            };
            (uploads_url, token, upload.rest)
        }
    };

    if name.is_some() && files.len() > 1 {
        bail!("--name takes a single file");
    }

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(120))
        .build()?;

    for path in files {
        let filename = match &name {
            Some(name) => name.clone(),
            None => path
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::to_owned)
                .with_context(|| format!("{} has no valid file name", path.display()))?,
        };
        match upload_file(
            &client,
            &uploads_url,
            &token,
            &path,
            &filename,
            upload.chunk_size,
            !upload.no_resume,
        )
        .await?
        {
            Outcome::Done(name) => println!("uploads/{name}"),
            Outcome::Interrupted => return Ok(ExitCode::from(130)),
        }
    }
    Ok(ExitCode::SUCCESS)
}

/// Where a session's uploads are, as `--url` says it.
#[derive(Debug, PartialEq, Eq)]
struct Target {
    /// `{base}/uploads`, with no trailing slash or query.
    uploads: Url,
    /// What `?token=` carried.
    token: Option<String>,
    /// The one file a link to put a file names, as `{base}/uploads/<name>` of
    /// `sessions.file_link`: its ticket takes that file alone.
    file: Option<String>,
}

/// Reads a session's address, its `/uploads`, or a link to put one file at
/// `/uploads/<name>`.
fn parse_uploads_url(raw: &str) -> anyhow::Result<Target> {
    let mut url = Url::parse(raw.trim()).with_context(|| format!("invalid URL {raw:?}"))?;
    let token = url
        .query_pairs()
        .find(|(key, _)| key == "token")
        .map(|(_, value)| value.into_owned())
        .filter(|value| !value.is_empty());
    url.set_query(None);
    url.set_fragment(None);
    let trimmed = url.path().trim_end_matches('/').to_owned();
    let (base, file) = match trimmed.rsplit_once('/') {
        Some((base, name)) if base.ends_with("/uploads") && !name.is_empty() => {
            let name = percent_encoding::percent_decode_str(name)
                .decode_utf8()
                .with_context(|| format!("the file name in {raw:?} is not UTF-8"))?;
            let base = base.strip_suffix("/uploads").unwrap_or(base);
            (base.to_owned(), Some(name.into_owned()))
        }
        _ => (
            trimmed
                .strip_suffix("/uploads")
                .unwrap_or(&trimmed)
                .to_owned(),
            None,
        ),
    };
    url.set_path(&format!("{base}/uploads"));
    Ok(Target {
        uploads: url,
        token,
        file,
    })
}

async fn upload_file(
    client: &Client,
    uploads_url: &Url,
    token: &str,
    path: &Path,
    filename: &str,
    chunk_size: usize,
    resume: bool,
) -> anyhow::Result<Outcome> {
    let mut file = File::open(path)
        .await
        .with_context(|| format!("failed to open {}", path.display()))?;
    let meta = file
        .metadata()
        .await
        .with_context(|| format!("failed to inspect {}", path.display()))?;
    anyhow::ensure!(meta.is_file(), "{} is not a regular file", path.display());
    let length = meta.len();
    let mtime_nanos = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_nanos());

    let state_path = (length > 0).then(|| resume_path(uploads_url, filename, length, mtime_nanos));

    // Try to resume an earlier upload of the same file to the same session.
    let mut resumed: Option<(Url, u64)> = None;
    if resume
        && let Some(Some(state_file)) = &state_path
        && let Some(cached) = read_resume(state_file)
    {
        match head_offset(client, &cached, token).await {
            Attempt::Ok(Some((offset, remote_len))) if remote_len == length => {
                if offset == length {
                    let name = fetch_receipt(client, &cached, token)
                        .await
                        .unwrap_or_else(|| filename.to_owned());
                    remove_resume(state_file);
                    info!(file = %name, size = %fmt_bytes(length), "already uploaded");
                    return Ok(Outcome::Done(name));
                }
                info!(
                    file = %filename,
                    from = %fmt_bytes(offset),
                    total = %fmt_bytes(length),
                    "resuming upload"
                );
                resumed = Some((cached, offset));
            }
            Attempt::Ok(_) => {
                remove_resume(state_file);
            }
            Attempt::Interrupted => return Ok(Outcome::Interrupted),
            Attempt::Fatal(err) => return Err(err),
            Attempt::Retry(err) => {
                warn!("failed to check previous upload, starting fresh: {err:#}");
                remove_resume(state_file);
            }
        }
    }

    let (upload_url, mut offset) = match resumed {
        Some(resumed) => resumed,
        None => match create_upload(client, uploads_url, token, filename, length).await? {
            Created::Done(name) => {
                info!(file = %name, size = %fmt_bytes(length), "uploaded");
                return Ok(Outcome::Done(name));
            }
            Created::Started(url) => {
                if let Some(Some(state_file)) = &state_path {
                    write_resume(state_file, &url);
                }
                (url, 0)
            }
            Created::Interrupted => return Ok(Outcome::Interrupted),
        },
    };

    let mut progress = Progress::new(filename, length);
    progress.show(offset);
    let mut retries = 0usize;
    let mut synced = true;

    while offset < length {
        if !synced {
            match head_offset(client, &upload_url, token).await {
                Attempt::Ok(Some((server_offset, _))) => {
                    offset = server_offset;
                    progress.show(offset);
                    if offset >= length {
                        let name = fetch_receipt(client, &upload_url, token)
                            .await
                            .unwrap_or_else(|| filename.to_owned());
                        if let Some(Some(state_file)) = &state_path {
                            remove_resume(state_file);
                        }
                        progress.finish(&name);
                        return Ok(Outcome::Done(name));
                    }
                    synced = true;
                }
                Attempt::Ok(None) => {
                    if let Some(Some(state_file)) = &state_path {
                        remove_resume(state_file);
                    }
                    progress.clear();
                    bail!("the upload is no longer on the session");
                }
                Attempt::Fatal(err) => {
                    progress.clear();
                    return Err(err);
                }
                Attempt::Interrupted => {
                    progress.interrupted(offset);
                    return Ok(Outcome::Interrupted);
                }
                Attempt::Retry(err) => {
                    let Some(&delay) = RETRY_DELAYS.get(retries) else {
                        progress.clear();
                        return Err(err.context("failed to resume upload after retries"));
                    };
                    retries += 1;
                    progress.clear();
                    warn!("upload check failed ({err:#}); retrying in {delay}s");
                    if !sleep_or_interrupt(Duration::from_secs(delay)).await {
                        progress.interrupted(offset);
                        return Ok(Outcome::Interrupted);
                    }
                    continue;
                }
            }
        }

        let want = usize::try_from((length - offset).min(chunk_size as u64)).expect("fits chunk");
        file.seek(SeekFrom::Start(offset))
            .await
            .with_context(|| format!("failed to seek {}", path.display()))?;
        let mut buf = vec![0u8; want];
        file.read_exact(&mut buf)
            .await
            .with_context(|| format!("failed to read {}", path.display()))?;

        match patch_chunk(client, &upload_url, token, offset, buf).await {
            Attempt::Ok(Patched {
                new_offset,
                uploaded,
            }) => {
                retries = 0;
                offset = new_offset;
                progress.show(offset);
                if offset >= length {
                    let name = uploaded
                        .map(|done| done.name)
                        .unwrap_or_else(|| filename.to_owned());
                    if let Some(Some(state_file)) = &state_path {
                        remove_resume(state_file);
                    }
                    progress.finish(&name);
                    return Ok(Outcome::Done(name));
                }
            }
            Attempt::Retry(err) => {
                let Some(&delay) = RETRY_DELAYS.get(retries) else {
                    progress.clear();
                    return Err(err.context("upload failed after retries"));
                };
                retries += 1;
                synced = false;
                progress.clear();
                warn!(
                    "chunk at {} failed ({err:#}); retrying in {delay}s",
                    fmt_bytes(offset)
                );
                if !sleep_or_interrupt(Duration::from_secs(delay)).await {
                    progress.interrupted(offset);
                    return Ok(Outcome::Interrupted);
                }
            }
            Attempt::Fatal(err) => {
                progress.clear();
                return Err(err);
            }
            Attempt::Interrupted => {
                progress.interrupted(offset);
                return Ok(Outcome::Interrupted);
            }
        }
    }

    if let Some(Some(state_file)) = &state_path {
        remove_resume(state_file);
    }
    progress.finish(filename);
    Ok(Outcome::Done(filename.to_owned()))
}

enum Created {
    Started(Url),
    Done(String),
    Interrupted,
}

async fn create_upload(
    client: &Client,
    uploads_url: &Url,
    token: &str,
    filename: &str,
    length: u64,
) -> anyhow::Result<Created> {
    let encoded_name = base64::engine::general_purpose::STANDARD.encode(filename.as_bytes());
    let metadata = format!("filename {encoded_name}");
    let mut retries = 0usize;
    loop {
        let request = client
            .post(uploads_url.as_str())
            .bearer_auth(token)
            .header(TUS_RESUMABLE, TUS_VERSION)
            .header(UPLOAD_LENGTH, length.to_string())
            .header(UPLOAD_METADATA, &metadata)
            .send();
        let response = tokio::select! {
            response = request => response,
            () = interrupted() => return Ok(Created::Interrupted),
        };
        let response = match response {
            Ok(response) => response,
            Err(err) => {
                let Some(&delay) = RETRY_DELAYS.get(retries) else {
                    return Err(err).context("failed to start upload");
                };
                retries += 1;
                warn!("failed to start upload ({err}); retrying in {delay}s");
                if !sleep_or_interrupt(Duration::from_secs(delay)).await {
                    return Ok(Created::Interrupted);
                }
                continue;
            }
        };
        let status = response.status();
        let headers = response.headers().clone();
        let text = response.text().await.unwrap_or_default();
        if status == StatusCode::CREATED {
            if length == 0 {
                let name = serde_json::from_str::<Uploaded>(&text)
                    .map(|done| done.name)
                    .unwrap_or_else(|_| filename.to_owned());
                return Ok(Created::Done(name));
            }
            let location = headers
                .get(header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .context("the session answered 201 Created without a Location header")?;
            let upload_url = uploads_url
                .join(location)
                .with_context(|| format!("invalid upload Location {location:?}"))?;
            return Ok(Created::Started(upload_url));
        }
        if retryable_status(status) {
            let Some(&delay) = RETRY_DELAYS.get(retries) else {
                bail!("{}", refusal(status, &text));
            };
            retries += 1;
            warn!(
                "upload start refused ({}); retrying in {delay}s",
                refusal(status, &text)
            );
            if !sleep_or_interrupt(Duration::from_secs(delay)).await {
                return Ok(Created::Interrupted);
            }
            continue;
        }
        if status == StatusCode::NOT_FOUND && text.trim().is_empty() {
            bail!("the session takes no uploads (enable the `uploads` feature) or was not found");
        }
        bail!("{}", refusal(status, &text));
    }
}

async fn head_offset(
    client: &Client,
    upload_url: &Url,
    token: &str,
) -> Attempt<Option<(u64, u64)>> {
    let request = client
        .head(upload_url.as_str())
        .bearer_auth(token)
        .header(TUS_RESUMABLE, TUS_VERSION)
        .send();
    let response = tokio::select! {
        response = request => response,
        () = interrupted() => return Attempt::Interrupted,
    };
    let response = match response {
        Ok(response) => response,
        Err(err) => return Attempt::Retry(err.into()),
    };
    let status = response.status();
    if status == StatusCode::NOT_FOUND || status == StatusCode::GONE {
        return Attempt::Ok(None);
    }
    if status.is_success() {
        let Some(offset) = header_u64(response.headers(), &UPLOAD_OFFSET) else {
            return Attempt::Fatal(anyhow::anyhow!(
                "the session answered HEAD without Upload-Offset"
            ));
        };
        let Some(length) = header_u64(response.headers(), &UPLOAD_LENGTH) else {
            return Attempt::Fatal(anyhow::anyhow!(
                "the session answered HEAD without Upload-Length"
            ));
        };
        return Attempt::Ok(Some((offset, length)));
    }
    let text = response.text().await.unwrap_or_default();
    let err = anyhow::anyhow!("{}", refusal(status, &text));
    if retryable_status(status) {
        Attempt::Retry(err)
    } else {
        Attempt::Fatal(err)
    }
}

struct Patched {
    new_offset: u64,
    uploaded: Option<Uploaded>,
}

async fn patch_chunk(
    client: &Client,
    upload_url: &Url,
    token: &str,
    offset: u64,
    chunk: Vec<u8>,
) -> Attempt<Patched> {
    let chunk_len = chunk.len() as u64;
    let request = client
        .patch(upload_url.as_str())
        .bearer_auth(token)
        .header(TUS_RESUMABLE, TUS_VERSION)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/offset+octet-stream"),
        )
        .header(UPLOAD_OFFSET, offset.to_string())
        .header(header::CONTENT_LENGTH, chunk_len.to_string())
        .body(chunk)
        .send();
    let response = tokio::select! {
        response = request => response,
        () = interrupted() => return Attempt::Interrupted,
    };
    let response = match response {
        Ok(response) => response,
        Err(err) => return Attempt::Retry(err.into()),
    };
    let status = response.status();
    let headers = response.headers().clone();
    let text = match response.text().await {
        Ok(text) => text,
        Err(err) => return Attempt::Retry(err.into()),
    };
    if status == StatusCode::NO_CONTENT || status == StatusCode::OK {
        let new_offset = header_u64(&headers, &UPLOAD_OFFSET).unwrap_or(offset + chunk_len);
        let uploaded = if status == StatusCode::OK && !text.trim().is_empty() {
            serde_json::from_str::<Uploaded>(&text).ok()
        } else {
            None
        };
        return Attempt::Ok(Patched {
            new_offset,
            uploaded,
        });
    }
    let err = anyhow::anyhow!("{}", refusal(status, &text));
    if retryable_status(status) {
        Attempt::Retry(err)
    } else {
        Attempt::Fatal(err)
    }
}

async fn fetch_receipt(client: &Client, upload_url: &Url, token: &str) -> Option<String> {
    let response = client
        .get(upload_url.as_str())
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json::<Uploaded>().await.ok().map(|done| done.name)
}

fn header_u64(headers: &HeaderMap, name: &HeaderName) -> Option<u64> {
    headers.get(name)?.to_str().ok()?.trim().parse().ok()
}

fn retryable_status(status: StatusCode) -> bool {
    status != StatusCode::INSUFFICIENT_STORAGE
        && (status.is_server_error()
            || matches!(
                status,
                StatusCode::REQUEST_TIMEOUT
                    | StatusCode::CONFLICT
                    | StatusCode::LOCKED
                    | StatusCode::TOO_MANY_REQUESTS
            ))
}

fn refusal(status: StatusCode, body: &str) -> String {
    let body = body.trim();
    if body.is_empty() {
        status.to_string()
    } else {
        format!("{status}: {body}")
    }
}

fn resume_path(
    uploads_url: &Url,
    filename: &str,
    length: u64,
    mtime_nanos: u128,
) -> Option<PathBuf> {
    let cache = dirs::cache_dir()?.join("aperture").join("uploads");
    let mut hasher = Sha256::new();
    hasher.update(uploads_url.as_str().as_bytes());
    hasher.update(b"\0");
    hasher.update(filename.as_bytes());
    hasher.update(b"\0");
    hasher.update(length.to_le_bytes());
    hasher.update(mtime_nanos.to_le_bytes());
    let key = data_encoding::HEXLOWER.encode(&hasher.finalize());
    Some(cache.join(key))
}

fn read_resume(path: &Path) -> Option<Url> {
    let text = std::fs::read_to_string(path).ok()?;
    Url::parse(text.trim()).ok()
}

fn write_resume(path: &Path, url: &Url) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, url.as_str());
}

fn remove_resume(path: &Path) {
    let _ = std::fs::remove_file(path);
}

async fn interrupted() {
    let _ = tokio::signal::ctrl_c().await;
}

async fn sleep_or_interrupt(duration: Duration) -> bool {
    tokio::select! {
        () = tokio::time::sleep(duration) => true,
        () = interrupted() => false,
    }
}

struct Progress<'a> {
    name: &'a str,
    total: u64,
    tty: bool,
    shown: bool,
}

impl<'a> Progress<'a> {
    fn new(name: &'a str, total: u64) -> Self {
        Self {
            name,
            total,
            tty: std::io::stderr().is_terminal(),
            shown: false,
        }
    }

    fn show(&mut self, offset: u64) {
        if !self.tty {
            return;
        }
        let pct = if self.total == 0 {
            100
        } else {
            ((offset as u128 * 100) / self.total as u128).min(100)
        };
        let mut stderr = std::io::stderr().lock();
        let _ = write!(
            stderr,
            "\r{}: {} / {} ({pct}%)\x1b[K",
            self.name,
            fmt_bytes(offset),
            fmt_bytes(self.total)
        );
        let _ = stderr.flush();
        self.shown = true;
    }

    fn clear(&mut self) {
        if self.shown {
            let mut stderr = std::io::stderr().lock();
            let _ = write!(stderr, "\r\x1b[K");
            let _ = stderr.flush();
            self.shown = false;
        }
    }

    fn finish(&mut self, name: &str) {
        if self.tty {
            let mut stderr = std::io::stderr().lock();
            let _ = writeln!(stderr, "\r{name}: {} (100%)\x1b[K", fmt_bytes(self.total));
            self.shown = false;
        } else {
            info!(file = %name, size = %fmt_bytes(self.total), "uploaded");
        }
    }

    fn interrupted(&mut self, offset: u64) {
        self.clear();
        warn!(
            file = %self.name,
            sent = %fmt_bytes(offset),
            total = %fmt_bytes(self.total),
            "interrupted; run again to resume"
        );
    }
}

fn fmt_bytes(bytes: u64) -> String {
    const UNITS: [(&str, u64); 3] = [("GiB", 1 << 30), ("MiB", 1 << 20), ("KiB", 1 << 10)];
    for (unit, size) in UNITS {
        if bytes >= size {
            return match bytes % size {
                0 => format!("{} {unit}", bytes / size),
                _ => format!("{:.1} {unit}", bytes as f64 / size as f64),
            };
        }
    }
    format!("{bytes} B")
}
