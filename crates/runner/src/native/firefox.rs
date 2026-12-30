mod frames;
mod identity;
mod pickers;
mod transport;
mod windows;

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, ensure};
use aperture_compositor::{Handle, Viewport};
use aperture_runner::Spec;
use async_trait::async_trait;
use browse_bidi::{BiDiBrowserDriver, BiDiError, BiDiTransport};
use browse_core::{BrowserDriver, DriverInfo, TabDriver, TargetId};
use serde_json::json;
use tokio::{
    sync::{Mutex, broadcast, watch},
    task::AbortHandle,
    time::timeout,
};
use uuid::Uuid;

use self::pickers::Pickers;
use super::{Native, Page, Pages, Saved};
use crate::pages::{Bindings, Request};

pub(crate) fn unpack(path: &Path) -> anyhow::Result<()> {
    match fs::remove_dir_all(path) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    fs::create_dir_all(path)?;
    let manifest = json!({
        "manifest_version": 2,
        "name": "Aperture windows",
        "version": "1.0",
        "background": {"scripts": ["windows.js"]},
        "browser_specific_settings": {"gecko": {"id": "windows@aperture.tarik02.me"}},
    });
    fs::write(path.join("manifest.json"), manifest.to_string())?;
    fs::write(path.join("windows.js"), include_str!("firefox/windows.js"))?;
    fs::write(path.join("nonce"), Uuid::new_v4().simple().to_string())?;
    Ok(())
}

struct Firefox {
    driver: Arc<BiDiBrowserDriver>,
    marionette: PathBuf,
    pages: watch::Receiver<Pages>,
    pickers: Arc<Pickers>,
    bindings: Bindings,
    downloads: broadcast::Sender<Saved>,
    tasks: Vec<AbortHandle>,
    closing: Mutex<()>,
}

pub(super) async fn connect(
    spec: &Spec,
    shared: &Path,
    compositor: Handle,
) -> anyhow::Result<Arc<dyn Native>> {
    let extension = spec.runtime_dir.join("extension");
    let nonce = fs::read_to_string(extension.join("nonce"))?;
    let transport = transport::connect(&shared.join("devtools.sock")).await?;
    let session = transport
        .send(
            "session.new",
            json!({
                "capabilities": {"alwaysMatch": {"unhandledPromptBehavior": {"default": "ignore"}}}
            }),
        )
        .await?;
    let version = session["capabilities"]["browserVersion"]
        .as_str()
        .unwrap_or_default();
    let driver = BiDiBrowserDriver::new(
        DriverInfo {
            id: "bidi+ws".into(),
            name: "WebDriver BiDi".into(),
            protocol: "webdriver-bidi".into(),
            transport: "ws".into(),
            browser: format!("Firefox {version}"),
        },
        transport.clone(),
    )
    .await?;
    let behavior = if spec.features.downloads {
        json!({"type":"allowed", "destinationFolder":"/files/downloads"})
    } else {
        json!({"type":"denied"})
    };
    transport
        .send(
            "browser.setDownloadBehavior",
            json!({"downloadBehavior": behavior}),
        )
        .await?;
    let mut events = vec![
        "browsingContext.navigationCommitted",
        "browsingContext.historyUpdated",
        "browsingContext.load",
        "script.message",
    ];
    if spec.features.downloads {
        events.push("browsingContext.downloadEnd");
    }
    if spec.features.uploads {
        events.push("input.fileDialogOpened");
    }
    transport
        .send("session.subscribe", json!({"events": events}))
        .await?;
    transport
        .send(
            "webExtension.install",
            json!({"extensionData": {"type": "path", "path": extension}}),
        )
        .await?;

    let viewport = Viewport {
        width: spec.viewport.width,
        height: spec.viewport.height,
        scale: spec.viewport.scale,
    };
    frames::install(transport.as_ref()).await?;
    let bindings = Bindings::default();
    let (publish, pages) = watch::channel(Pages::default());
    let mut tasks = vec![
        tokio::spawn(frames::follow(
            transport.clone(),
            pages.clone(),
            bindings.clone(),
        ))
        .abort_handle(),
        tokio::spawn(windows::follow(
            transport.clone(),
            compositor,
            viewport,
            nonce,
            publish,
        ))
        .abort_handle(),
    ];
    let (downloads, _) = broadcast::channel(128);
    if spec.features.downloads {
        let saved = downloads.clone();
        let mut events = transport.events();
        tasks.push(
            tokio::spawn(async move {
                loop {
                    let event = match events.recv().await {
                        Ok(event) => event,
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => return,
                    };
                    if event.method == "browsingContext.downloadEnd"
                        && event.params["status"] == "complete"
                        && let Ok(file) = serde_json::from_value(event.params)
                    {
                        let _ = saved.send(file);
                    }
                }
            })
            .abort_handle(),
        );
    }
    let pickers = Arc::new(Pickers::default());
    if spec.features.uploads {
        tasks.push(tokio::spawn(pickers.clone().follow(transport, pages.clone())).abort_handle());
    }
    let firefox = Arc::new(Firefox {
        driver,
        pages,
        pickers,
        bindings,
        downloads,
        tasks,
        marionette: shared.join("marionette.sock"),
        closing: Mutex::new(()),
    });
    firefox.wait_for_page(None).await?;
    Ok(firefox)
}

impl Drop for Firefox {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl Firefox {
    async fn wait_for_page(&self, id: Option<&str>) -> anyhow::Result<()> {
        let mut pages = self.pages.clone();
        timeout(
            Duration::from_secs(15),
            pages.wait_for(|pages| {
                pages
                    .bound
                    .iter()
                    .any(|page| id.is_none_or(|id| page.id == id))
            }),
        )
        .await
        .context("Firefox did not present a verified window")??;
        Ok(())
    }

    fn published(&self, id: &str) -> bool {
        self.pages.borrow().bound.iter().any(|page| page.id == id)
    }
}

#[async_trait]
impl Native for Firefox {
    fn inspector(self: Arc<Self>, spec: &aperture_runner::Spec) -> anyhow::Result<axum::Router> {
        crate::live::frontend::firefox(spec)
    }

    fn bindings(&self) -> &Bindings {
        &self.bindings
    }

    fn downloads(&self) -> broadcast::Receiver<Saved> {
        self.downloads.subscribe()
    }

    fn pages(&self) -> watch::Receiver<Pages> {
        self.pages.clone()
    }

    async fn open(&self) -> anyhow::Result<String> {
        // Firefox's background=true waits for the opener to regain Wayland focus.
        let create = self
            .driver
            .transport()
            .send("browsingContext.create", json!({"type":"window"}));
        let reply = timeout(Duration::from_secs(10), create)
            .await
            .context("Firefox did not open a window")??;
        let target = TargetId::from(
            reply["context"]
                .as_str()
                .context("Firefox returned no browsing context")?,
        );
        if let Err(error) = self.wait_for_page(Some(target.as_str())).await {
            let _ = timeout(Duration::from_secs(2), self.driver.close(&target)).await;
            return Err(error);
        }
        Ok(target.as_str().to_owned())
    }

    async fn close(&self, id: &str) -> anyhow::Result<()> {
        let _guard = self.closing.lock().await;
        if !self.published(id) {
            return Ok(());
        }
        if self.pages.borrow().len() == 1 {
            self.open().await?;
        }
        self.driver.close(&TargetId::from(id)).await?;
        let mut pages = self.pages.clone();
        timeout(
            Duration::from_secs(5),
            pages.wait_for(|pages| !pages.contains(id)),
        )
        .await
        .context("Firefox did not close the tab")??;
        Ok(())
    }

    async fn attach(&self, id: &str) -> anyhow::Result<Arc<dyn TabDriver>> {
        ensure!(self.published(id), "Firefox page is not bound to a window");
        Ok(self.driver.attach(&TargetId::from(id)).await?)
    }

    fn requests(&self) -> Option<watch::Receiver<Vec<Request>>> {
        Some(self.pickers.requests())
    }

    async fn answer(&self, id: u64, files: Vec<PathBuf>) -> anyhow::Result<bool> {
        self.pickers
            .answer(self.driver.transport().as_ref(), id, files)
            .await
    }

    async fn shutdown(&self) -> anyhow::Result<()> {
        for task in &self.tasks {
            task.abort();
        }
        self.driver.shutdown().await;
        match self.driver.transport().send("session.end", json!({})).await {
            Ok(_) | Err(BiDiError::Closed) => (),
            Err(error) => return Err(error.into()),
        }
        timeout(Duration::from_secs(10), transport::quit(&self.marionette))
            .await
            .context("Firefox shutdown blocked before saving the session")?
    }
}
