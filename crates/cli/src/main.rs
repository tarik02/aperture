//! `aperture`, a client of Aperture: keeps a control plane's address and a token, lists,
//! makes and deletes its sessions, attaches a tunnel to a session, uploads files into a
//! session, and runs a session on this machine.

mod config;
mod control;
mod oauth;
mod run;
mod tunnel;
mod upload;

use std::{io::IsTerminal, process::ExitCode};

use anyhow::Context;
use clap::{Parser, Subcommand};

#[derive(Clone, Copy, clap::ValueEnum)]
enum Engine {
    Chromium,
    /// Firefox (experimental).
    Firefox,
    /// WebKitGTK (experimental).
    Webkit,
}

impl Engine {
    fn name(self) -> &'static str {
        match self {
            Self::Chromium => "chromium",
            Self::Firefox => "firefox",
            Self::Webkit => "webkit",
        }
    }
}

#[derive(Parser)]
#[command(name = "aperture", version, about)]
struct Arguments {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Keeps a control plane's address and a token for the commands that use one: of a login
    /// in the browser, or an API token given.
    Login {
        /// The control plane, such as `https://aperture.example.com`.
        url: String,
        /// An API token of the control plane, `apc_…`, in place of a login in the browser.
        /// Read from standard input when that is no terminal.
        #[arg(long, env = "APERTURE_TOKEN", hide_env_values = true)]
        token: Option<String>,
    },
    /// The sessions of the control plane logged in to.
    #[command(subcommand)]
    Sessions(control::Sessions),
    Tunnel(tunnel::Tunnel),
    Upload(upload::Upload),
    Run(run::Run),
}

#[tokio::main]
async fn main() -> anyhow::Result<ExitCode> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .with_writer(std::io::stderr)
        .with_target(false)
        .without_time()
        .init();
    #[expect(
        deprecated,
        reason = "the CLI cross-builds with ring and only a C compiler"
    )]
    rustls::crypto::ring::default_provider()
        .install_default()
        .expect("nothing installed a provider before");

    match Arguments::parse().command {
        Command::Login { url, token } => {
            let url = url.trim().trim_end_matches('/').to_owned();
            let http = control::http()?;
            let given = |token: String| config::Config {
                url: url.clone(),
                token: token.trim().to_owned(),
                grant: None,
            };
            let config = match token {
                Some(token) => given(token),
                None if std::io::stdin().is_terminal() => oauth::login(&http, &url).await?,
                None => {
                    let mut token = String::new();
                    std::io::stdin()
                        .read_line(&mut token)
                        .context("failed to read the token")?;
                    given(token)
                }
            };
            anyhow::ensure!(!config.token.is_empty(), "no token given");
            let account = control::Control::new(config.clone())?
                .get("/account")
                .await?;
            // A login that came before is of no use once this one is kept.
            if let Ok(Some(before)) = config::kept()
                && before.url == config.url
            {
                oauth::give_back(&http, &before).await;
            }
            let who = ["name", "email", "id"]
                .iter()
                .find_map(|field| account[field].as_str())
                .unwrap_or("an account");
            let kept = config::write(&config)?;
            println!(
                "logged in to {} as {who}; kept in {}",
                config.url,
                kept.display()
            );
        }
        Command::Sessions(command) => control::sessions(command).await?,
        Command::Tunnel(tunnel) => tunnel::run(tunnel).await?,
        Command::Upload(upload) => return upload::run(upload).await,
        Command::Run(run) => return run::run(run).await,
    }
    Ok(ExitCode::SUCCESS)
}
