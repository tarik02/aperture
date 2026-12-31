//! The control plane's API, as the token kept by `aperture login` reaches it.

use anyhow::Context;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};

use crate::{
    Engine,
    config::{self, Config},
    oauth,
};

/// What the control plane answered a request with, when it refused it.
#[derive(Debug, thiserror::Error)]
#[error("{status}: {said}")]
pub struct Refused {
    pub status: StatusCode,
    pub said: String,
}

pub struct Control {
    url: String,
    /// Renewed as it runs out, by one caller at a time.
    config: tokio::sync::Mutex<Config>,
    http: reqwest::Client,
}

/// A client for the control plane, saying it is this program.
pub fn http() -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent(concat!("aperture-cli/", env!("CARGO_PKG_VERSION")))
        .build()?)
}

impl Control {
    pub fn new(config: Config) -> anyhow::Result<Self> {
        Ok(Self {
            url: config.url.clone(),
            config: tokio::sync::Mutex::new(config),
            http: http()?,
        })
    }

    /// The control plane, `https://…`.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// A token that is good now: one of a login in the browser is renewed once it runs out.
    pub async fn token(&self) -> anyhow::Result<String> {
        let mut config = self.config.lock().await;
        if oauth::stale(&config) {
            *config = oauth::renew(&self.http, &config).await?;
        }
        Ok(config.token.clone())
    }

    /// Calls the API at `path`, below `/api/control`, and gives what it answered in `data`.
    pub async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> anyhow::Result<Value> {
        Ok(self.answer(method, path, body).await?["data"].take())
    }

    pub async fn get(&self, path: &str) -> anyhow::Result<Value> {
        self.call(Method::GET, path, None).await
    }

    /// Everything a list at `path` has, page after page.
    pub async fn list(&self, path: &str) -> anyhow::Result<Vec<Value>> {
        let mut all = Vec::new();
        let mut asked = path.to_owned();
        loop {
            let mut page = self.answer(Method::GET, &asked, None).await?;
            if let Value::Array(items) = page["data"].take() {
                all.extend(items);
            }
            let Some(next) = page["meta"]["next"].as_str() else {
                return Ok(all);
            };
            let joint = if path.contains('?') { '&' } else { '?' };
            let cursor =
                percent_encoding::utf8_percent_encode(next, percent_encoding::NON_ALPHANUMERIC);
            asked = format!("{path}{joint}cursor={cursor}");
        }
    }

    /// The whole of what the API answered at `path`: `data`, and `meta` beside it for a list.
    async fn answer(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> anyhow::Result<Value> {
        let url = format!("{}/api/control{path}", self.url);
        let token = self.token().await?;
        let mut request = self.http.request(method, &url).bearer_auth(token);
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request
            .send()
            .await
            .with_context(|| format!("failed to reach {}", self.url))?;
        let status = response.status();
        let text = response.text().await?;
        if !status.is_success() {
            let said = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|answer| answer["error"]["message"].as_str().map(str::to_owned))
                .unwrap_or(text);
            return Err(Refused { status, said }.into());
        }
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).with_context(|| format!("{url} answered no JSON"))
    }
}

#[derive(clap::Subcommand)]
pub enum Sessions {
    /// Lists them.
    #[command(alias = "list")]
    Ls,
    /// Makes one, and says its id.
    New {
        #[arg(long)]
        label: Option<String>,
        /// Browser to use. Defaults to Chromium, or the snapshot's browser if given.
        #[arg(long, value_enum)]
        engine: Option<Engine>,
        /// The snapshot it starts from.
        #[arg(long)]
        snapshot: Option<String>,
        /// The workspace it is of; the account's own without.
        #[arg(long)]
        workspace: Option<String>,
    },
    /// Deletes them.
    #[command(alias = "delete")]
    Rm {
        #[arg(required = true)]
        ids: Vec<String>,
    },
}

pub async fn sessions(command: Sessions) -> anyhow::Result<()> {
    let control = Control::new(config::read()?)?;
    match command {
        Sessions::Ls => {
            let sessions = control.list("/sessions").await?;
            let text = |value: &Value| value.as_str().unwrap_or("-").to_owned();
            let headers = ["ID", "STATE", "ENGINE", "NODE", "LABEL"].map(String::from);
            let mut rows = vec![headers];
            rows.extend(sessions.iter().map(|session| {
                [
                    text(&session["id"]),
                    text(&session["observedState"]),
                    session["engine"].as_str().unwrap_or("chromium").to_owned(),
                    text(&session["nodeName"]),
                    text(&session["label"]),
                ]
            }));
            let [ids, states, engines, nodes] = rows.iter().fold([0; 4], |widths, row| {
                [0, 1, 2, 3].map(|column| widths[column].max(row[column].len()))
            });
            for [id, state, engine, node, label] in rows {
                println!(
                    "{id:<ids$}  {state:<states$}  {engine:<engines$}  {node:<nodes$}  {label}"
                );
            }
        }
        Sessions::New {
            label,
            engine,
            snapshot,
            workspace,
        } => {
            let mut asked = json!({});
            if let Some(engine) = engine {
                asked["engine"] = json!(engine.name());
            }
            for (field, value) in [
                ("label", label),
                ("snapshotId", snapshot),
                ("workspaceId", workspace),
            ] {
                if let Some(value) = value {
                    asked[field] = Value::String(value);
                }
            }
            let session = control
                .call(Method::POST, "/sessions", Some(&asked))
                .await?;
            println!("{}", session["id"].as_str().unwrap_or_default());
        }
        Sessions::Rm { ids } => {
            for id in ids {
                control
                    .call(Method::DELETE, &format!("/sessions/{id}"), None)
                    .await
                    .with_context(|| format!("failed to delete {id}"))?;
            }
        }
    }
    Ok(())
}
