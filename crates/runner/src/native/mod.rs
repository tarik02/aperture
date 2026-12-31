pub mod firefox;
mod webkit;

use crate::pages::History;
use anyhow::Context;
use aperture_compositor::WindowId;
use aperture_runner::{Cdp, Engine, Spec};
use async_trait::async_trait;
use browse_core::TabDriver;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::{broadcast, watch};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Page {
    pub id: String,
    pub window: WindowId,
    pub title: String,
    pub url: String,
    pub opener: Option<String>,
    pub history: History,
}

#[derive(Default, Debug, PartialEq, Eq)]
pub struct Pages {
    pub bound: Vec<Page>,
    /// A live context between verified windows keeps its tab, but cannot take input.
    pub unbound: BTreeSet<String>,
}

impl Pages {
    pub fn contains(&self, id: &str) -> bool {
        self.unbound.contains(id) || self.bound.iter().any(|page| page.id == id)
    }

    pub fn is_empty(&self) -> bool {
        self.bound.is_empty() && self.unbound.is_empty()
    }

    pub fn len(&self) -> usize {
        self.bound.len() + self.unbound.len()
    }
}

#[derive(Clone, serde::Deserialize)]
pub struct Saved {
    pub filepath: PathBuf,
    pub url: String,
}

#[async_trait]
pub trait Native: Send + Sync {
    fn inspector(self: Arc<Self>, spec: &Spec) -> anyhow::Result<axum::Router>;
    fn downloads(&self) -> broadcast::Receiver<Saved>;
    fn pages(&self) -> watch::Receiver<Pages>;
    async fn open(&self) -> anyhow::Result<String>;
    async fn close(&self, id: &str) -> anyhow::Result<()>;
    async fn attach(&self, id: &str) -> anyhow::Result<Arc<dyn TabDriver>>;
    async fn navigate(&self, id: &str, url: &str) -> anyhow::Result<()> {
        self.attach(id).await?.navigate(url, None).await?;
        Ok(())
    }
    async fn go(&self, id: &str, along: crate::pages::Along) -> anyhow::Result<()> {
        use crate::pages::Along;
        let driver = self.attach(id).await?;
        match along {
            Along::Reload => driver.reload(false).await?,
            Along::Back | Along::Forward => {
                driver
                    .traverse_history(if along == Along::Back { -1 } else { 1 })
                    .await?;
            }
        }
        Ok(())
    }
    async fn shutdown(&self) -> anyhow::Result<()>;
    fn bindings(&self) -> &crate::pages::Bindings;
    fn requests(&self) -> Option<watch::Receiver<Vec<crate::pages::Request>>> {
        None
    }
    async fn answer(&self, _id: u64, _files: Vec<PathBuf>) -> anyhow::Result<bool> {
        Ok(false)
    }
}

#[derive(Clone)]
pub enum Browser {
    Chromium(crate::cdp::Client),
    Native(Arc<dyn Native>),
}

impl Browser {
    pub async fn disconnected(&self) {
        match self {
            Self::Chromium(_) => std::future::pending().await,
            Self::Native(native) => {
                let mut pages = native.pages();
                while pages.changed().await.is_ok() {}
            }
        }
    }

    pub fn cdp(&self) -> Option<&crate::cdp::Client> {
        match self {
            Self::Chromium(client) => Some(client),
            Self::Native(_) => None,
        }
    }
}

pub async fn connect(
    spec: &Spec,
    devtools_socket: &Path,
    compositor: aperture_compositor::Handle,
) -> anyhow::Result<(Browser, Option<Cdp>)> {
    let shared = devtools_socket
        .parent()
        .context("missing browser sockets")?;

    let native = match spec.engine {
        Engine::Chromium => {
            let endpoint = crate::browser::endpoint(devtools_socket).await?;
            let client = crate::cdp::connect(&endpoint).await?;
            return anyhow::Ok((Browser::Chromium(client), Some(endpoint)));
        }
        Engine::Firefox => firefox::connect(spec, shared, compositor).await?,
        Engine::Webkit => webkit::connect(spec, shared, compositor).await?,
    };
    Ok((Browser::Native(native), None))
}

pub fn check_navigation(url: &str) -> browse_core::DriverResult<()> {
    if url == "about:blank"
        || url::Url::parse(url)
            .is_ok_and(|parsed| matches!(parsed.scheme(), "http" | "https" | "data" | "blob"))
    {
        return Ok(());
    }
    Err(browse_core::DriverError::Refused(
        "not a page on the web".into(),
    ))
}
