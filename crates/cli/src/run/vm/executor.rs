//! The VM's executor, by its Connect API in JSON (`proto/aperture/executor/v1`).

use std::time::Duration;

use anyhow::{Context, bail};
use aperture_vm::Secret;
use serde::Deserialize;
use serde_json::{Value, json};

pub struct Executor {
    pub url: String,
    pub token: Secret,
    http: reqwest::Client,
}

#[derive(Deserialize)]
struct CreateSessionResponse {
    session: Session,
}

#[derive(Deserialize)]
struct Session {
    id: String,
}

impl Executor {
    pub fn new(port: u16, token: Secret) -> anyhow::Result<Self> {
        Ok(Self {
            url: format!("http://127.0.0.1:{port}"),
            token,
            http: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
        })
    }

    pub async fn healthy(&self) -> bool {
        // QEMU may take a connection before the guest has a network, and leave it open.
        self.http
            .get(format!("{}/health", self.url))
            .timeout(Duration::from_millis(750))
            .send()
            .await
            .is_ok_and(|answer| answer.status().is_success())
    }

    /// Starts a session that may use all of the VM, and says its ID.
    pub async fn create_session(&self) -> anyhow::Result<String> {
        let created = self
            .post(
                "/aperture.executor.v1.ExecutorService/CreateSession",
                &json!({"limits": {"memoryBytes": "0"}}),
            )
            .await
            .context("failed to create a session")?;
        let created: CreateSessionResponse = serde_json::from_slice(&created)?;
        Ok(created.session.id)
    }

    pub async fn open_demo(&self, session: &str) -> anyhow::Result<()> {
        self.post(
            &format!("/sessions/{session}/targets"),
            &json!({"url": "http://127.0.0.2:8081/"}),
        )
        .await
        .context("failed to open the demo")?;
        Ok(())
    }

    async fn post(&self, path: &str, body: &Value) -> anyhow::Result<Vec<u8>> {
        let answer = self
            .http
            .post(format!("{}{path}", self.url))
            .bearer_auth(self.token.expose())
            .timeout(Duration::from_secs(150))
            .json(body)
            .send()
            .await?;
        let status = answer.status();
        let said = answer.bytes().await?;
        if !status.is_success() {
            bail!("{status}: {}", String::from_utf8_lossy(&said));
        }
        Ok(said.into())
    }
}
