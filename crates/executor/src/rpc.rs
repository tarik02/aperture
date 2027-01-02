//! The executor's service over ConnectRPC, on [`Sessions`].

use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::Duration as Every,
};

use aperture_runner::{Browser, Engine, Feature, Features, Network, Tcp, Udp, proxy};
use aperture_store::{SnapshotRecord, StoreError};
use buffa::{EnumValue, MessageField};
use buffa_types::google::protobuf::{Duration, Timestamp};
use clap::ValueEnum;
use connectrpc::{
    ConnectError, ErrorCode, RequestContext, Response, ServiceRequest, ServiceResult, ServiceStream,
};
use futures_util::stream;

use crate::{
    asked::Asked,
    limits::Limits,
    proto::aperture::executor::v1::{self as pb, ExecutorService, watch_sessions_response::Event},
    sessions::{self, Error, Session, Sessions, State},
};

/// How often the sessions are looked at for whoever watches them. Much of what changes
/// about a session is what its runner says, which nobody is told of as it happens.
const WATCHED_EVERY: Every = Every::from_millis(500);

pub struct Executor {
    pub sessions: Arc<Sessions>,
    pub shutdown: tokio::sync::watch::Receiver<bool>,
}

impl ExecutorService for Executor {
    async fn get_executor(
        &self,
        _ctx: RequestContext,
        _request: ServiceRequest<'_, pb::GetExecutorRequest>,
    ) -> ServiceResult<pb::GetExecutorResponse> {
        let config = self.sessions.config();
        Response::ok(pb::GetExecutorResponse {
            executor: MessageField::some(pb::Executor {
                version: aperture_runner::VERSION.clone(),
                engines: config
                    .setup
                    .engines()
                    .map(|engine| engine.name().to_owned())
                    .collect(),
                features: features_message(config.setup.features()),
                network: MessageField::some(network_message(config.setup.network())),
                limits: MessageField::some(limits_message(config.limits)),
                holds_resources: config.groups.is_some(),
                shares_snapshots: config.snapshots.is_some(),
                ..Default::default()
            }),
            ..Default::default()
        })
    }

    async fn create_session(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::CreateSessionRequest>,
    ) -> ServiceResult<pb::CreateSessionResponse> {
        let request = request.to_owned_message();
        let proxy = request.proxy.as_option().map(proxy_config);
        let limits = request.limits.as_option().map(limits).unwrap_or_default();
        let options = options(&request)?;
        let engine = request
            .engine
            .as_deref()
            .map(|name| Engine::from_str(name, false))
            .transpose()
            .map_err(|reason| ConnectError::new(ErrorCode::InvalidArgument, reason))?;
        let session = self
            .sessions
            .create(sessions::Create {
                engine,
                snapshot_id: request.snapshot_id,
                suspended: request.suspended,
                proxy,
                limits,
                options,
                storage_state: request.storage_state,
            })
            .await?;
        Response::ok(pb::CreateSessionResponse {
            session: MessageField::some(session.into()),
            ..Default::default()
        })
    }

    async fn get_session(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::GetSessionRequest>,
    ) -> ServiceResult<pb::GetSessionResponse> {
        Response::ok(pb::GetSessionResponse {
            session: MessageField::some(self.sessions.get(request.id)?.into()),
            ..Default::default()
        })
    }

    async fn list_sessions(
        &self,
        _ctx: RequestContext,
        _request: ServiceRequest<'_, pb::ListSessionsRequest>,
    ) -> ServiceResult<pb::ListSessionsResponse> {
        Response::ok(pb::ListSessionsResponse {
            sessions: self.sessions.list()?.into_iter().map(Into::into).collect(),
            ..Default::default()
        })
    }

    async fn suspend_session(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::SuspendSessionRequest>,
    ) -> ServiceResult<pb::SuspendSessionResponse> {
        Response::ok(pb::SuspendSessionResponse {
            session: MessageField::some(self.sessions.suspend(request.id).await?.into()),
            ..Default::default()
        })
    }

    async fn resume_session(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::ResumeSessionRequest>,
    ) -> ServiceResult<pb::ResumeSessionResponse> {
        Response::ok(pb::ResumeSessionResponse {
            session: MessageField::some(
                self.sessions
                    .resume(request.id, request.takeover)
                    .await?
                    .into(),
            ),
            ..Default::default()
        })
    }

    async fn update_session_proxy(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::UpdateSessionProxyRequest>,
    ) -> ServiceResult<pb::UpdateSessionProxyResponse> {
        let request = request.to_owned_message();
        let proxy = request.proxy.as_option().map(proxy_config);
        self.sessions.set_proxy(&request.id, proxy).await?;
        Response::ok(pb::UpdateSessionProxyResponse::default())
    }

    async fn update_session_limits(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::UpdateSessionLimitsRequest>,
    ) -> ServiceResult<pb::UpdateSessionLimitsResponse> {
        let request = request.to_owned_message();
        let limits = request.limits.as_option().map(limits).unwrap_or_default();
        self.sessions.set_limits(&request.id, limits).await?;
        Response::ok(pb::UpdateSessionLimitsResponse::default())
    }

    async fn update_session_features(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::UpdateSessionFeaturesRequest>,
    ) -> ServiceResult<pb::UpdateSessionFeaturesResponse> {
        let request = request.to_owned_message();
        let features = features_asked(request.features.as_option())?;
        self.sessions.set_features(&request.id, features).await?;
        Response::ok(pb::UpdateSessionFeaturesResponse::default())
    }

    async fn update_session_browser(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::UpdateSessionBrowserRequest>,
    ) -> ServiceResult<pb::UpdateSessionBrowserResponse> {
        let request = request.to_owned_message();
        let browser = browser_asked(request.browser.as_option());
        self.sessions.set_browser(&request.id, browser).await?;
        Response::ok(pb::UpdateSessionBrowserResponse::default())
    }

    async fn delete_session(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::DeleteSessionRequest>,
    ) -> ServiceResult<pb::DeleteSessionResponse> {
        self.sessions.delete(request.id).await?;
        Response::ok(pb::DeleteSessionResponse::default())
    }

    async fn watch_sessions(
        &self,
        _ctx: RequestContext,
        _request: ServiceRequest<'_, pb::WatchSessionsRequest>,
    ) -> ServiceResult<ServiceStream<pb::WatchSessionsResponse>> {
        let sessions = self.sessions.clone();
        let shutdown = self.shutdown.clone();
        // What was last told of each session, with where its browser events stood, and what
        // is yet to be told.
        let told: HashMap<String, (pb::Session, Option<String>)> = HashMap::new();
        let waiting: VecDeque<pb::WatchSessionsResponse> = VecDeque::new();
        let state = (told, waiting, false, shutdown);
        let events = stream::unfold(
            state,
            move |(mut told, mut waiting, mut looked, mut shutdown)| {
                let sessions = sessions.clone();
                async move {
                    loop {
                        if let Some(event) = waiting.pop_front() {
                            return Some((Ok(event), (told, waiting, looked, shutdown)));
                        }
                        if *shutdown.borrow() {
                            return None;
                        }
                        // Everything there is is told at once; what changes, as it is seen to.
                        if looked {
                            tokio::select! {
                                _ = tokio::time::sleep(WATCHED_EVERY) => {}
                                _ = shutdown.changed() => return None,
                            }
                        }
                        looked = true;
                        let now = sessions.list().and_then(|now| {
                            now.into_iter()
                                .map(|session| {
                                    let head = sessions.events_head(&session)?;
                                    let mut session = pb::Session::from(session);
                                    // What it uses is another number every time it is looked at.
                                    session.usage = MessageField::none();
                                    Ok((session.id.clone(), (session, head)))
                                })
                                .collect::<Result<HashMap<_, _>, Error>>()
                        });
                        let now = match now {
                            Ok(now) => now,
                            Err(err) => {
                                return Some((Err(err.into()), (told, waiting, looked, shutdown)));
                            }
                        };
                        let event = |event| pb::WatchSessionsResponse {
                            event: Some(event),
                            ..Default::default()
                        };
                        for id in told.keys().filter(|id| !now.contains_key(*id)) {
                            waiting.push_back(event(Event::Gone(id.clone())));
                        }
                        let mut now_by_id: Vec<_> = now.iter().collect();
                        now_by_id.sort_by_key(|(id, _)| *id);
                        for (id, (session, head)) in now_by_id {
                            let before = told.get(id);
                            if before.map(|(session, _)| session) != Some(session) {
                                waiting.push_back(event(Event::Session(Box::new(session.clone()))));
                            }
                            if let Some(cursor) = head
                                && before.and_then(|(_, head)| head.as_ref()) != Some(cursor)
                            {
                                waiting.push_back(event(Event::EventsHead(Box::new(
                                    pb::EventsHead {
                                        session_id: id.clone(),
                                        cursor: cursor.clone(),
                                        ..Default::default()
                                    },
                                ))));
                            }
                        }
                        told = now;
                    }
                }
            },
        );
        Response::ok(Box::pin(events) as ServiceStream<_>)
    }

    async fn evict_session(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::EvictSessionRequest>,
    ) -> ServiceResult<pb::EvictSessionResponse> {
        self.sessions.evict(request.id).await?;
        Response::ok(pb::EvictSessionResponse::default())
    }

    async fn list_stored_sessions(
        &self,
        _ctx: RequestContext,
        _request: ServiceRequest<'_, pb::ListStoredSessionsRequest>,
    ) -> ServiceResult<pb::ListStoredSessionsResponse> {
        let sessions = self.sessions.stored().await?.into_iter();
        Response::ok(pb::ListStoredSessionsResponse {
            sessions: sessions
                .map(|(session, held_by)| pb::StoredSession {
                    id: session.id,
                    engine: session.engine.name().to_owned(),
                    snapshot_id: session.snapshot_id,
                    created_at: MessageField::some(timestamp(session.created_at_ms)),
                    held_by,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        })
    }

    async fn create_snapshot(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::CreateSnapshotRequest>,
    ) -> ServiceResult<pb::CreateSnapshotResponse> {
        let snapshot = self
            .sessions
            .snapshot(request.session_id, request.name)
            .await?;
        Response::ok(pb::CreateSnapshotResponse {
            snapshot: MessageField::some(snapshot_message(snapshot)),
            ..Default::default()
        })
    }

    async fn get_snapshot(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::GetSnapshotRequest>,
    ) -> ServiceResult<pb::GetSnapshotResponse> {
        Response::ok(pb::GetSnapshotResponse {
            snapshot: MessageField::some(snapshot_message(
                self.sessions.get_snapshot(request.id).await?,
            )),
            ..Default::default()
        })
    }

    async fn list_snapshots(
        &self,
        _ctx: RequestContext,
        _request: ServiceRequest<'_, pb::ListSnapshotsRequest>,
    ) -> ServiceResult<pb::ListSnapshotsResponse> {
        Response::ok(pb::ListSnapshotsResponse {
            snapshots: self
                .sessions
                .snapshots()
                .await?
                .into_iter()
                .map(snapshot_message)
                .collect(),
            ..Default::default()
        })
    }

    async fn delete_snapshot(
        &self,
        _ctx: RequestContext,
        request: ServiceRequest<'_, pb::DeleteSnapshotRequest>,
    ) -> ServiceResult<pb::DeleteSnapshotResponse> {
        self.sessions.delete_snapshot(request.id).await?;
        Response::ok(pb::DeleteSnapshotResponse::default())
    }
}

impl From<Session> for pb::Session {
    fn from(session: Session) -> Self {
        let state = match session.state {
            State::Suspended => pb::SessionState::SESSION_STATE_SUSPENDED,
            State::Starting => pb::SessionState::SESSION_STATE_STARTING,
            State::Restoring => pb::SessionState::SESSION_STATE_RESTORING,
            State::Running => pb::SessionState::SESSION_STATE_RUNNING,
            State::Suspending => pb::SessionState::SESSION_STATE_SUSPENDING,
            State::Failed => pb::SessionState::SESSION_STATE_FAILED,
        };
        let status = session.status;
        let endpoints = match session.state {
            State::Running | State::Restoring => {
                let path = sessions::path(&session.record.id);
                MessageField::some(pb::Endpoints {
                    cdp_path: if session.record.engine == Engine::Chromium {
                        format!("{path}/cdp")
                    } else {
                        String::new()
                    },
                    mcp_path: format!("{path}/mcp"),
                    tunnel_path: format!("{path}/tunnel"),
                    path,
                    ..Default::default()
                })
            }
            _ => MessageField::none(),
        };
        pb::Session {
            state: EnumValue::from(state),
            engine: session.record.engine.name().to_owned(),
            snapshot_id: session.record.snapshot_id,
            created_at: MessageField::some(timestamp(session.record.created_at_ms)),
            endpoints,
            failure: match session.state {
                State::Failed => status.and_then(|status| status.failure),
                _ => None,
            },
            limits: MessageField::some(limits_message(session.limits)),
            usage: session
                .usage
                .map(|usage| pb::Usage {
                    memory_bytes: usage.memory,
                    memory_peak_bytes: usage.memory_peak,
                    cpu_time: MessageField::some(Duration::from(usage.cpu)),
                    tasks: usage.tasks,
                    oom_kills: usage.oom_kills,
                    ..Default::default()
                })
                .into(),
            idle_since: session.idle_since_ms.map(timestamp).into(),
            features: features_message(session.features),
            network: MessageField::some(network_message(session.network)),
            browser: MessageField::some(browser_message(session.browser)),
            asleep: session.record.asleep && session.state == State::Suspended,
            id: session.record.id,
            ..Default::default()
        }
    }
}

const FEATURES: [(pb::Feature, Feature); 9] = [
    (pb::Feature::FEATURE_SOUND, Feature::Sound),
    (pb::Feature::FEATURE_UPLOADS, Feature::Uploads),
    (pb::Feature::FEATURE_DOWNLOADS, Feature::Downloads),
    (pb::Feature::FEATURE_RECORDINGS, Feature::Recordings),
    (pb::Feature::FEATURE_CLIPBOARD, Feature::Clipboard),
    (pb::Feature::FEATURE_MCP, Feature::Mcp),
    (pb::Feature::FEATURE_CDP, Feature::Cdp),
    (pb::Feature::FEATURE_DEVTOOLS, Feature::Devtools),
    (pb::Feature::FEATURE_TUNNEL, Feature::Tunnel),
];

fn features_message(features: Features) -> Vec<EnumValue<pb::Feature>> {
    FEATURES
        .into_iter()
        .filter(|(_, feature)| features.has(*feature))
        .map(|(feature, _)| EnumValue::from(feature))
        .collect()
}

fn network_message(network: Network) -> pb::Network {
    pb::Network {
        tcp: EnumValue::from(match network.tcp {
            Tcp::Proxied => pb::NetworkTcp::NETWORK_TCP_PROXIED,
            Tcp::Direct => pb::NetworkTcp::NETWORK_TCP_DIRECT,
        }),
        udp: EnumValue::from(match network.udp {
            Udp::None => pb::NetworkUdp::NETWORK_UDP_NONE,
            Udp::Direct => pb::NetworkUdp::NETWORK_UDP_DIRECT,
        }),
        ..Default::default()
    }
}

fn browser_message(browser: Browser) -> pb::Browser {
    pb::Browser {
        overlay_scrollbars: browser.overlay_scrollbars,
        instant_scrolling: browser.instant_scrolling,
        reduced_motion: browser.reduced_motion,
        autoplay: browser.autoplay,
        no_web_security: browser.no_web_security,
        ..Default::default()
    }
}

/// How a request says the session's browser behaves, or the engine's defaults.
fn browser_asked(browser: Option<&pb::Browser>) -> Browser {
    browser.map_or_else(Browser::default, |browser| Browser {
        overlay_scrollbars: browser.overlay_scrollbars,
        instant_scrolling: browser.instant_scrolling,
        reduced_motion: browser.reduced_motion,
        autoplay: browser.autoplay,
        no_web_security: browser.no_web_security,
    })
}

fn limits_message(limits: Limits) -> pb::Limits {
    pb::Limits {
        memory_bytes: limits.memory,
        swap_bytes: limits.swap,
        cpus: limits.cpus,
        tasks: limits.tasks,
        suspend_idle_after: limits.idle().map(Duration::from).into(),
        keep_recordings: limits.keep_recordings().map(Duration::from).into(),
        upload_bytes: limits.upload_bytes,
        tab_close_after: limits.tab_close_after().map(Duration::from).into(),
        tab_close_most: limits.tab_close_most().map(Duration::from).into(),
        ..Default::default()
    }
}

/// What a request says a session offers; none for all the executor's sessions do.
fn features_asked(features: Option<&pb::Features>) -> Result<Option<Vec<Feature>>, ConnectError> {
    let Some(features) = features else {
        return Ok(None);
    };
    let known = features.on.iter().map(|asked| {
        let named = FEATURES
            .into_iter()
            .find(|(feature, _)| asked.as_known() == Some(*feature));
        named.map(|(_, feature)| feature)
    });
    let known: Option<Vec<Feature>> = known.collect();
    known.map(Some).ok_or_else(|| {
        ConnectError::new(
            ErrorCode::InvalidArgument,
            "a feature that is none".to_owned(),
        )
    })
}

/// What a request says of the session's own options.
fn options(request: &pb::CreateSessionRequest) -> Result<Asked, ConnectError> {
    let unknown = |what: &str| ConnectError::new(ErrorCode::InvalidArgument, what.to_owned());
    let features = features_asked(request.features.as_option())?;
    let network = request.network.as_option();
    let tcp = match network.map(|network| network.tcp.as_known()) {
        None | Some(Some(pb::NetworkTcp::NETWORK_TCP_UNSPECIFIED)) => None,
        Some(Some(pb::NetworkTcp::NETWORK_TCP_PROXIED)) => Some(Tcp::Proxied),
        Some(Some(pb::NetworkTcp::NETWORK_TCP_DIRECT)) => Some(Tcp::Direct),
        Some(None) => return Err(unknown("a network for TCP that is none")),
    };
    let udp = match network.map(|network| network.udp.as_known()) {
        None | Some(Some(pb::NetworkUdp::NETWORK_UDP_UNSPECIFIED)) => None,
        Some(Some(pb::NetworkUdp::NETWORK_UDP_NONE)) => Some(Udp::None),
        Some(Some(pb::NetworkUdp::NETWORK_UDP_DIRECT)) => Some(Udp::Direct),
        Some(None) => return Err(unknown("a network for UDP that is none")),
    };
    let browser = browser_asked(request.browser.as_option());
    Ok(Asked {
        features,
        tcp,
        udp,
        browser,
    })
}

fn limits(limits: &pb::Limits) -> Limits {
    Limits {
        memory: limits.memory_bytes,
        swap: limits.swap_bytes,
        cpus: limits.cpus,
        tasks: limits.tasks,
        // One that is less than nothing, or is no duration, is none: as no limit is.
        idle_ms: limits.suspend_idle_after.as_option().map(|after| {
            Every::try_from(after.clone()).map_or(0, |after| after.as_millis() as u64)
        }),
        keep_recordings_ms: limits
            .keep_recordings
            .as_option()
            .map(|kept| Every::try_from(kept.clone()).map_or(0, |kept| kept.as_millis() as u64)),
        upload_bytes: limits.upload_bytes,
        tab_close_after_ms: limits.tab_close_after.as_option().map(|after| {
            Every::try_from(after.clone()).map_or(0, |after| after.as_millis() as u64)
        }),
        tab_close_most_ms: limits
            .tab_close_most
            .as_option()
            .map(|most| Every::try_from(most.clone()).map_or(0, |most| most.as_millis() as u64)),
    }
}

fn proxy_config(proxy: &pb::ProxyConfig) -> proxy::Config {
    proxy::Config {
        upstreams: proxy
            .upstreams
            .iter()
            .map(|(name, upstream)| {
                let upstream = proxy::Upstream {
                    url: upstream.url.clone(),
                    auth: upstream.auth.clone(),
                };
                (name.clone(), upstream)
            })
            .collect(),
        rules: proxy
            .rules
            .iter()
            .map(|rule| proxy::Rule {
                matches: rule.r#match.clone(),
                via: rule.via.clone(),
                to: rule.to.clone(),
                tls: rule.tls,
            })
            .collect(),
        dns: proxy
            .dns
            .as_option()
            .map_or_else(Default::default, |dns| proxy::Dns {
                servers: dns.servers.clone(),
                records: dns
                    .records
                    .iter()
                    .map(|record| proxy::Record {
                        name: record.name.clone(),
                        addresses: record.addresses.clone(),
                    })
                    .collect(),
            }),
    }
}

fn snapshot_message(snapshot: SnapshotRecord) -> pb::Snapshot {
    pb::Snapshot {
        id: snapshot.id,
        engine: snapshot.engine.name().to_owned(),
        name: snapshot.name,
        session_id: snapshot.session_id,
        created_at: MessageField::some(timestamp(snapshot.created_at_ms)),
        ..Default::default()
    }
}

fn timestamp(ms: u64) -> Timestamp {
    Timestamp::from_unix((ms / 1000) as i64, (ms % 1000) as i32 * 1_000_000)
}

impl From<Error> for ConnectError {
    fn from(err: Error) -> Self {
        let code = match &err {
            Error::Store(StoreError::SessionNotFound(_) | StoreError::SnapshotNotFound(_)) => {
                ErrorCode::NotFound
            }
            Error::Store(StoreError::InvalidId(_))
            | Error::Proxy(_)
            | Error::Limits(_)
            | Error::State(_) => ErrorCode::InvalidArgument,
            Error::NotRunning(_)
            | Error::Store(StoreError::EngineMismatch { .. })
            | Error::NoCgroups
            | Error::Options(_)
            | Error::Held { .. }
            | Error::SharesNone
            | Error::Runs(_)
            | Error::OnlyHere(_) => ErrorCode::FailedPrecondition,
            Error::Store(_) | Error::Start { .. } | Error::Stop(_) | Error::Io(..) => {
                ErrorCode::Internal
            }
        };
        ConnectError::new(code, err.to_string())
    }
}
