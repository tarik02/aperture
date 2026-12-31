//! A session that runs on its own: `aperture-runner serve` makes its directories, and
//! serves its endpoints to whoever holds its token, as an executor serves those of its
//! sessions.

use std::{
    fs,
    hash::{Hash, Hasher},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use anyhow::Context;
use aperture_gateway::{Listen, Listening, Origin, Refused, auth::Keys};
use aperture_runner::{
    Cdp, Devtools, Engine, Features, Live, Profile, Spec,
    options::{Directories, Options},
};
use futures_util::future::BoxFuture;
use tracing::{info, warn};

/// Runs one browser session on its own, for whoever holds its token: the session's
/// endpoints are served here, as an executor serves those of its sessions.
#[derive(clap::Parser)]
#[command(
    name = "aperture-runner serve",
    bin_name = "aperture-runner serve",
    version
)]
pub struct Serve {
    /// The session's own directory: its profile, its files and what else it keeps from
    /// one run to the next. Made when there is none.
    #[arg(long, env = "APERTURE_DATA")]
    data: PathBuf,
    /// Which browser uses this directory. A profile cannot change engines.
    #[arg(long, env = "APERTURE_ENGINE", value_enum, default_value_t)]
    engine: Engine,
    /// An address, or a Unix socket as `unix:PATH`. At port 0 the system chooses one, and
    /// the address is written to `address` in the session's directory.
    #[arg(long, env = "APERTURE_LISTEN", default_value = "127.0.0.1:7900")]
    listen: Listen,
    /// The session's id, for whoever gives it one: tickets have to name it then. The
    /// session itself has no use for one.
    #[arg(long, env = "APERTURE_SESSION_ID")]
    id: Option<String>,
    /// Sockets and the state of the running session. A directory of its own below
    /// `$XDG_RUNTIME_DIR` by default.
    #[arg(long, env = "APERTURE_RUNTIME_DIR")]
    runtime_dir: Option<PathBuf>,
    /// The token requests carry. Generated into the session's directory by default.
    #[arg(long, env = "APERTURE_TOKEN_FILE")]
    token_file: Option<PathBuf>,
    /// The public key tickets are signed with: Ed25519, as PEM. A ticket lets one person
    /// into the session; none are taken without a key.
    #[arg(long, env = "APERTURE_TICKET_KEY")]
    ticket_key: Option<PathBuf>,
    /// An origin whose pages may reach the session from a browser, such as
    /// `https://app.example.com`, or `*` for any. A browser refuses the pages of every
    /// other origin but the session's own. May be repeated.
    #[arg(
        long = "cors-origin",
        env = "APERTURE_CORS_ORIGINS",
        value_delimiter = ','
    )]
    cors_origins: Vec<Origin>,
    #[command(flatten)]
    options: Options,
}

/// Downloads the browser `serve` runs where it is named none, into the user's cache, and
/// says where it is.
#[derive(clap::Parser)]
#[command(
    name = "aperture-runner browser install",
    bin_name = "aperture-runner browser install",
    version
)]
pub struct Install {
    /// The release whose browser it is, or `nightly`. This runner's own by default.
    #[arg(long)]
    pub release: Option<String>,
    /// Which browser to download.
    #[arg(long, env = "APERTURE_ENGINE", value_enum, default_value_t)]
    pub engine: Engine,
}

impl Serve {
    /// Downloads the browser the session runs where it is named none, unless it is there.
    pub async fn download_browser(&mut self) -> anyhow::Result<()> {
        self.check_engine()?;
        self.options.download_browser(self.engine).await
    }

    fn check_engine(&self) -> anyhow::Result<()> {
        let marker = self.data.join("engine");
        let previous = match fs::read_to_string(&marker) {
            Ok(name) => name,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                if !self.data.join("profile").try_exists()? {
                    return Ok(());
                }
                Engine::Chromium.name().to_owned()
            }
            Err(err) => {
                return Err(err).with_context(|| format!("failed to read {}", marker.display()));
            }
        };
        anyhow::ensure!(
            previous.trim() == self.engine.name(),
            "{} holds a {} profile and cannot be used with {}",
            self.data.display(),
            previous.trim(),
            self.engine.name()
        );
        Ok(())
    }

    /// The session's spec, and what it is served with.
    pub fn session(self) -> anyhow::Result<(Spec, Front)> {
        let private = |dir: &Path| {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)
                .with_context(|| format!("failed to make {}", dir.display()))
        };
        private(&self.data)?;
        let directory = fs::File::open(&self.data)?;
        directory
            .try_lock()
            .context("the session directory is in use")?;
        self.check_engine()?;
        let marker = self.data.join("engine");
        if !marker.try_exists()? {
            fs::write(&marker, self.engine.name())?;
        }
        for name in ["profile", "work", "cache", "files", "state"] {
            private(&self.data.join(name))?;
        }
        let data = self.data.canonicalize()?;
        let within = |name: &str| data.join(name);
        // The directory tells one session's sockets from another's.
        let named = {
            let mut hasher = std::hash::DefaultHasher::new();
            data.hash(&mut hasher);
            format!("aperture-session-{:016x}", hasher.finish())
        };
        let runtime_dir = match self.runtime_dir {
            Some(dir) => dir,
            None => match std::env::var_os("XDG_RUNTIME_DIR").filter(|dir| !dir.is_empty()) {
                Some(dir) => PathBuf::from(dir).join(named),
                None => std::env::temp_dir().join(named),
            },
        };
        private(&runtime_dir)?;
        let mut keys = Keys::read(
            &self.token_file.unwrap_or_else(|| within("token")),
            self.ticket_key.as_deref(),
            // At the root, for a ticket that names it, or any ticket when it has no name.
            Box::new({
                let id = self.id.clone();
                move |session| {
                    id.as_deref()
                        .is_none_or(|id| id == session)
                        .then(String::new)
                }
            }),
        )?;
        // Nobody else is there to say what the operator is called.
        keys.names = true;
        let directories = Directories {
            profile: Profile {
                lowers: Vec::new(),
                upper: within("profile"),
                work: within("work"),
            },
            cache: within("cache"),
            files: within("files"),
            state: within("state"),
        };
        let setup = self.options.setup(
            Features {
                devtools: true,
                ..Features::default()
            },
            Some(self.engine),
        )?;
        let spec = setup.spec(
            self.id.as_deref().unwrap_or("own"),
            runtime_dir.canonicalize()?,
            directories,
            self.engine,
        );
        Ok((
            spec,
            Front {
                _directory: directory,
                origins: self.cors_origins,
                listen: self.listen,
                address_file: within("address"),
                listening: Mutex::new(None),
                keys: Mutex::new(Some(keys)),
            },
        ))
    }
}

/// Where a session that runs on its own is reached, and by whom.
pub struct Front {
    _directory: fs::File,
    listen: Listen,
    /// Where the address it listens at is written, once it is taken.
    address_file: PathBuf,
    /// From when the address is taken until the session is served.
    listening: Mutex<Option<Listening>>,
    origins: Vec<Origin>,
    /// Until the session is served.
    keys: Mutex<Option<Keys>>,
}

impl Front {
    /// Takes the address the session is served at, before anything of the session is
    /// started: an address that is another's fails the session while it has no browser
    /// yet, and nobody else takes it in the seconds a browser needs to start. Whoever
    /// connects before the session is served waits until it is.
    pub async fn listen(&self) -> anyhow::Result<()> {
        let listening = self
            .listen
            .bind()
            .await
            .with_context(|| format!("failed to listen on {}", self.listen))?;
        if let Some(address) = listening.address() {
            let mut making = self.address_file.as_os_str().to_owned();
            making.push(format!(".{}", std::process::id()));
            let making = PathBuf::from(making);
            fs::write(&making, format!("{address}\n"))
                .and_then(|()| fs::rename(&making, &self.address_file))
                .with_context(|| format!("failed to write {}", self.address_file.display()))?;
        }
        *self.listening.lock().expect("not poisoned") = Some(listening);
        Ok(())
    }

    /// Serves the session, from now until the task is aborted.
    pub async fn serve(
        &self,
        live: Live,
        cdp: Option<Cdp>,
        devtools: Option<Devtools>,
    ) -> anyhow::Result<tokio::task::JoinHandle<()>> {
        let own = Own {
            live,
            cdp,
            devtools,
        };
        let keys = self.keys.lock().expect("not poisoned").take();
        let keys = keys.context("the session is served already")?;
        let listening = self.listening.lock().expect("not poisoned").take();
        let listening = listening.context("the session's address was not taken")?;
        info!(listen = %self.listen, "session served");
        let routes = aperture_gateway::router(Arc::new(own), true);
        let app = aperture_gateway::guarded(routes, keys, &self.origins);
        Ok(tokio::spawn(async move {
            if let Err(err) = listening.serve(app, std::future::pending()).await {
                warn!("the session is no longer served: {err}");
            }
        }))
    }
}

/// The session itself, as the gateway reaches it.
struct Own {
    live: Live,
    /// None where the session does not serve its DevTools endpoint.
    cdp: Option<Cdp>,
    devtools: Option<Devtools>,
}

impl aperture_gateway::Sessions for Own {
    fn live<'a>(&'a self, _id: &'a str) -> BoxFuture<'a, Result<Live, Refused>> {
        Box::pin(async move { Ok(self.live.clone()) })
    }

    fn cdp<'a>(&'a self, _id: &'a str) -> BoxFuture<'a, Result<Cdp, Refused>> {
        Box::pin(async move {
            self.cdp.clone().ok_or_else(|| Refused {
                status: axum::http::StatusCode::NOT_FOUND,
                reason: "the session's DevTools endpoint is off".to_owned(),
            })
        })
    }

    fn devtools<'a>(&'a self, _id: &'a str) -> BoxFuture<'a, Result<Devtools, Refused>> {
        Box::pin(async move {
            self.devtools.clone().ok_or_else(|| Refused {
                status: axum::http::StatusCode::NOT_FOUND,
                reason: "the session's inspector is off".to_owned(),
            })
        })
    }

    fn present(&self, _id: &str) -> Box<dyn Send> {
        Box::new(())
    }
}
