//! A login in the browser: the control plane's OAuth, as an app on this machine is let
//! act as a person's account, and the renewing of the token it gives.

use std::{
    io::IsTerminal,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, bail};
use base64::Engine;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
};
use url::Url;

use crate::config::{self, Config, Grant};

const CLIENT_NAME: &str = "Aperture CLI";
/// What the commands do: sessions, and starting them from snapshots.
const SCOPES: &str = "sessions:write snapshots:read";
const CALLBACK_PATH: &str = "/callback";
/// A token is renewed this long before it runs out, so that a request made with it
/// arrives while it is still good.
const RENEW_BEFORE: u64 = 60;
const HEAD_MAX: usize = 16 * 1024;
const REQUEST_WAIT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct Metadata {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: String,
    revocation_endpoint: String,
    #[serde(default)]
    code_challenge_methods_supported: Vec<String>,
}

#[derive(Deserialize)]
struct Registration {
    client_id: String,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
}

#[derive(Deserialize)]
struct Failure {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

/// Why the token endpoint gave no tokens.
#[derive(Debug, thiserror::Error)]
#[error("{}", .description.as_deref().unwrap_or(.error))]
struct Refused {
    error: String,
    description: Option<String>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("the clock is after 1970")
        .as_secs()
}

fn random() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Whether `config`'s token is to be renewed before it is used.
pub fn stale(config: &Config) -> bool {
    config
        .grant
        .as_ref()
        .is_some_and(|grant| grant.expires_at <= now() + RENEW_BEFORE)
}

/// Lets the person log in at `url` in their browser, and gives what to keep of it.
pub async fn login(http: &reqwest::Client, url: &str) -> anyhow::Result<Config> {
    let metadata = discover(http, url).await?;

    // The browser is sent back here: an address on this machine, as the control plane lets
    // an app with no secret be answered at.
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .context("failed to listen for the browser")?;
    let redirect_uri = format!(
        "http://127.0.0.1:{}{CALLBACK_PATH}",
        listener.local_addr()?.port()
    );

    let registration: Registration = json(http.post(&metadata.registration_endpoint).json(
        &serde_json::json!({
            "client_name": CLIENT_NAME,
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        }),
    ))
    .await
    .context("the control plane registered no app to log in with")?;

    let state = random();
    let verifier = random();
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(Sha256::digest(verifier.as_bytes()));
    let mut authorize = Url::parse(&metadata.authorization_endpoint)?;
    authorize
        .query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &registration.client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &state)
        .append_pair("scope", SCOPES);

    eprintln!("Log in and approve in the browser:\n\n  {authorize}\n");
    let pasted = if std::io::stdin().is_terminal() {
        eprintln!(
            "On a machine with no browser, open it on another and paste here the address it ends at."
        );
        Some(pasted())
    } else {
        None
    };
    if let Err(err) = webbrowser::open(authorize.as_str()) {
        tracing::debug!("no browser opened: {err}");
    }

    let code = answer(listener, pasted, &state).await?;
    let issued_at = now();
    let tokens: Tokens = json(http.post(&metadata.token_endpoint).form(&[
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("client_id", &registration.client_id),
        ("redirect_uri", &redirect_uri),
        ("code_verifier", &verifier),
    ]))
    .await
    .context("the control plane gave no token for the login")?;
    Ok(Config {
        url: url.to_owned(),
        token: tokens.access_token,
        grant: Some(Grant {
            client_id: registration.client_id,
            token_endpoint: metadata.token_endpoint,
            revocation_endpoint: metadata.revocation_endpoint,
            refresh_token: tokens.refresh_token,
            expires_at: issued_at + tokens.expires_in,
        }),
    })
}

/// Gives `config` with a token that is good, renewed when it was about to run out.
///
/// The refresh token is spent when used, and another process may have spent it already:
/// what is kept is read first, and taken when it holds one that came after. Spending one
/// again some while later ends the grant on the control plane.
pub async fn renew(http: &reqwest::Client, config: &Config) -> anyhow::Result<Config> {
    let Some(grant) = &config.grant else {
        return Ok(config.clone());
    };
    let ours = |kept: &Config| {
        kept.url == config.url
            && kept
                .grant
                .as_ref()
                .is_some_and(|kept| kept.client_id == grant.client_id)
    };
    if let Some(kept) = config::kept()?.filter(ours)
        && kept.grant != config.grant
    {
        if !stale(&kept) {
            return Ok(kept);
        }
        return Box::pin(renew(http, &kept)).await;
    }

    let issued_at = now();
    let asked = http.post(&grant.token_endpoint).form(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", &grant.refresh_token),
        ("client_id", &grant.client_id),
    ]);
    let tokens: Tokens = match json(asked).await {
        Ok(tokens) => tokens,
        Err(err) => {
            if err
                .downcast_ref::<Refused>()
                .is_some_and(|refused| refused.error == "invalid_grant")
            {
                // Another process renewing at the same moment: it keeps what it got shortly.
                for _ in 0..10 {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    if let Some(kept) = config::kept()?.filter(ours)
                        && kept.grant != config.grant
                        && !stale(&kept)
                    {
                        return Ok(kept);
                    }
                }
                bail!(
                    "the login at {url} ran out or was taken back: run `aperture login {url}`",
                    url = config.url
                );
            }
            return Err(err.context(format!("failed to renew the token of {}", config.url)));
        }
    };
    let renewed = Config {
        url: config.url.clone(),
        token: tokens.access_token,
        grant: Some(Grant {
            refresh_token: tokens.refresh_token,
            expires_at: issued_at + tokens.expires_in,
            ..grant.clone()
        }),
    };
    // A login made since, to this control plane or another, is not undone.
    if config::kept()?.is_some_and(|kept| ours(&kept)) {
        config::write(&renewed)?;
    }
    Ok(renewed)
}

/// Ends the grant `config` holds, as a login that replaces it leaves it of no use.
pub async fn give_back(http: &reqwest::Client, config: &Config) {
    let Some(grant) = &config.grant else {
        return;
    };
    let given = http
        .post(&grant.revocation_endpoint)
        .form(&[
            ("token", grant.refresh_token.as_str()),
            ("client_id", &grant.client_id),
            ("token_type_hint", "refresh_token"),
        ])
        .send()
        .await;
    if let Err(err) = given {
        tracing::debug!("the earlier login was not given back: {err}");
    }
}

async fn discover(http: &reqwest::Client, url: &str) -> anyhow::Result<Metadata> {
    let response = http
        .get(format!("{url}/.well-known/oauth-authorization-server"))
        .send()
        .await
        .with_context(|| format!("failed to reach {url}"))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        bail!("{url} offers no login in the browser: pass an API token with --token");
    }
    let metadata: Metadata = response
        .error_for_status()?
        .json()
        .await
        .with_context(|| format!("{url} told nothing of how to log in"))?;
    let origin = Url::parse(url)?.origin();
    for endpoint in [
        &metadata.issuer,
        &metadata.authorization_endpoint,
        &metadata.token_endpoint,
        &metadata.registration_endpoint,
        &metadata.revocation_endpoint,
    ] {
        anyhow::ensure!(
            Url::parse(endpoint).is_ok_and(|endpoint| endpoint.origin() == origin),
            "{url} names {endpoint} to log in at, which is not of it"
        );
    }
    anyhow::ensure!(
        metadata
            .code_challenge_methods_supported
            .iter()
            .any(|method| method == "S256"),
        "{url} offers no login in the browser this can make: pass an API token with --token"
    );
    Ok(metadata)
}

/// What the request answered with, or why it was refused, as OAuth tells it.
async fn json<T: serde::de::DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> anyhow::Result<T> {
    let response = request.send().await?;
    let status = response.status();
    let text = response.text().await?;
    if !status.is_success() {
        if let Ok(failure) = serde_json::from_str::<Failure>(&text) {
            return Err(Refused {
                error: failure.error,
                description: failure.error_description,
            }
            .into());
        }
        bail!("{status}: {text}");
    }
    serde_json::from_str(&text).context("the answer was not the JSON expected")
}

/// Lines typed in the terminal, read on a thread of their own: one that waits on the
/// terminal holds no runtime from ending.
fn pasted() -> mpsc::UnboundedReceiver<String> {
    let (send, receive) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines() {
            let Ok(line) = line else { return };
            if send.send(line).is_err() {
                return;
            }
        }
    });
    receive
}

/// The code the browser is sent back with: to `listener`, or as the address pasted.
async fn answer(
    listener: TcpListener,
    mut pasted: Option<mpsc::UnboundedReceiver<String>>,
    state: &str,
) -> anyhow::Result<String> {
    // Each request is read apart: a browser opens connections ahead that it may send
    // nothing on.
    let (ended, mut ends) = mpsc::unbounded_channel();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (stream, _) = accepted.context("failed to take the browser's request")?;
                let ended = ended.clone();
                let state = state.to_owned();
                tokio::spawn(async move {
                    let read = tokio::time::timeout(REQUEST_WAIT, callback(stream, &state));
                    if let Ok(end) = read.await {
                        let _ = ended.send(end);
                    }
                });
            }
            Some(end) = ends.recv() => match end {
                Ok(Some(code)) => return Ok(code),
                Ok(None) => {}
                Err(err) => return Err(err),
            },
            Some(line) = async {
                match &mut pasted {
                    Some(pasted) => pasted.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                match Url::parse(line).map(|url| code_of(&url, state)) {
                    Ok(Ok(Some(code))) => return Ok(code),
                    Ok(Err(err)) => return Err(err),
                    Ok(Ok(None)) | Err(_) => {
                        eprintln!("That is not the address the login ended at; paste it whole.");
                    }
                }
            }
        }
    }
}

/// The code a login ended with at `url`; none where `url` is no end of this login.
fn code_of(url: &Url, state: &str) -> anyhow::Result<Option<String>> {
    if url.path() != CALLBACK_PATH {
        return Ok(None);
    }
    let pair = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if pair("state").as_deref() != Some(state) {
        return Ok(None);
    }
    if let Some(error) = pair("error") {
        match error.as_str() {
            "access_denied" => bail!("the login was not approved"),
            _ => bail!(
                "the login failed: {}",
                pair("error_description").unwrap_or(error)
            ),
        }
    }
    pair("code")
        .map(Some)
        .context("the login ended with no code")
}

/// Reads the browser's request and answers it. Gives the code, or none for a request that
/// is not the login's end, such as one for an icon.
async fn callback(mut stream: TcpStream, state: &str) -> anyhow::Result<Option<String>> {
    let mut head = Vec::new();
    let mut buffer = [0; 1024];
    while !head.windows(4).any(|window| window == b"\r\n\r\n") {
        let read = stream.read(&mut buffer).await?;
        if read == 0 || head.len() > HEAD_MAX {
            return Ok(None);
        }
        head.extend_from_slice(&buffer[..read]);
    }
    let head = String::from_utf8_lossy(&head);
    let target = head
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("GET "))
        .and_then(|line| line.split(' ').next())
        .unwrap_or_default();
    let ended = Url::parse(&format!("http://127.0.0.1{target}"))
        .map_err(anyhow::Error::from)
        .and_then(|url| code_of(&url, state));
    let (status, said) = match &ended {
        Ok(Some(_)) => ("200 OK", "Logged in. This tab can be closed."),
        Ok(None) => ("404 Not Found", "Nothing is here."),
        Err(_) => ("400 Bad Request", "The login failed: see the terminal."),
    };
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>Aperture</title><p style=\"font: 16px system-ui; margin: 2rem\">{said}</p>"
    );
    let response = format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\ncache-control: no-store\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    ended
}
