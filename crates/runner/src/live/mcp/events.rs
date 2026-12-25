//! SEP-3415 over stateless MCP (2026-07-28). Route by MCP-Method before rmcp:
//! push notifications belong on this POST's response, not a session-wide SSE channel.

use crate::events::{Batch, Event, Events, Log};
use axum::{
    Json,
    extract::{FromRequest, Request, State},
    http::{HeaderMap, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response, Sse, sse::Event as Message},
};
use chrono::{SecondsFormat, Utc};
use futures_util::{StreamExt, stream};
use rmcp::{
    ErrorData,
    model::{
        ErrorCode, Implementation, JsonRpcError, JsonRpcResponse, JsonRpcVersion2_0,
        ProtocolVersion, RequestId, SubscriptionsListenResult,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    convert::Infallible,
    num::{NonZeroU32, NonZeroUsize},
    time::Duration,
};
use tokio::{sync::watch, time::Instant};
use uuid::Uuid;

const VERSION: ProtocolVersion = ProtocolVersion::V_2026_07_28;
// SEP-3415's NotFound has no named constant in rmcp 3.11.
const EVENT_NOT_FOUND: ErrorCode = ErrorCode(-32023);
const NAME: &str = "aperture.browser";
const KINDS: &[&str] = &[
    "tab.opened",
    "tab.closed",
    "tab.navigated",
    "tab.title_changed",
    "lease.acquired",
    "lease.released",
    "download.completed",
];

fn descriptor() -> Value {
    let kind = json!({"type":"string","enum":KINDS});
    let tab = json!({"type":"integer","minimum":1,"maximum":u32::MAX});
    json!({
        "name": NAME,
        "description":"Live changes in this browser. Omit the cursor for future changes only. Read the tab for current content; notices carry no URLs or titles.",
        "delivery":["poll","push"],
        "inputSchema":{"type":"object","properties":{"kind":kind,"tab":tab},"additionalProperties":false},
        "payloadSchema":{"type":"object","required":["kind","tab"],"properties":{"kind":kind,"tab":{"anyOf":[tab,{"type":"null"}]}}}
    })
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    tab: Option<NonZeroU32>,
    kind: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Subscription {
    name: String,
    #[serde(default)]
    arguments: Filter,
    cursor: Option<String>,
    max_age_ms: Option<u64>,
    max_events: Option<NonZeroUsize>,
    heartbeat_ms: Option<u64>,
}

impl Filter {
    fn select(&self, batch: &mut Batch, max_age_ms: Option<u64>) {
        let now = Utc::now().timestamp_millis();
        batch.events.retain(|event| {
            if self.tab.is_some_and(|tab| event.tab != Some(tab.get()))
                || self.kind.as_ref().is_some_and(|kind| kind != event.kind)
            {
                return false;
            }
            let age = now
                .saturating_sub(event.timestamp.timestamp_millis())
                .max(0) as u64;
            let expired = max_age_ms.is_some_and(|limit| age > limit);
            batch.reset |= expired;
            !expired
        });
    }
}

fn occurrence(event: Event) -> Value {
    json!({
        "name":NAME,"eventId":event.id.to_string(),
        "timestamp":event.timestamp.to_rfc3339_opts(SecondsFormat::Millis,true),
        "data":{"kind":event.kind,"tab":event.tab}
    })
}

fn server_info() -> Implementation {
    Implementation::new("aperture", aperture_runner::VERSION.as_str())
}

/// Routing headers must agree unambiguously with the body, even through proxies.
fn single<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut values = headers.get_all(key).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn reject(id: Option<RequestId>, status: StatusCode, error: ErrorData) -> Response {
    (status, Json(JsonRpcError::new(id, error))).into_response()
}

pub(in crate::live) async fn dispatch(
    State(events): State<Events>,
    request: Request,
    next: Next,
) -> Response {
    if request.method() != Method::POST
        || !request
            .headers()
            .get_all("mcp-method")
            .iter()
            .any(|v| v.as_bytes().starts_with(b"events/"))
    {
        return next.run(request).await;
    }
    let headers = request.headers().clone();
    let Json(body) = match Json::<Value>::from_request(request, &()).await {
        Ok(json) => json,
        Err(error) if error.status() == StatusCode::BAD_REQUEST => {
            return reject(
                None,
                StatusCode::BAD_REQUEST,
                ErrorData::parse_error("Invalid JSON", None),
            );
        }
        Err(error) => return error.into_response(),
    };
    let id = RequestId::deserialize(&body["id"]).ok();
    let (Some(id), Some(method), Some("2.0")) =
        (id, body["method"].as_str(), body["jsonrpc"].as_str())
    else {
        return reject(
            None,
            StatusCode::BAD_REQUEST,
            ErrorData::invalid_request("Invalid events request", None),
        );
    };
    // As in rmcp, invalid arguments are in-band errors, unlike malformed routing metadata.
    let bad_request = |error| reject(Some(id.clone()), StatusCode::BAD_REQUEST, error);
    let invalid = |message| {
        reject(
            Some(id.clone()),
            StatusCode::OK,
            ErrorData::invalid_params(message, None),
        )
    };
    let complete = |mut result: Value| {
        result["resultType"] = json!("complete");
        result["_meta"] = json!({"io.modelcontextprotocol/serverInfo":server_info()});
        Json(JsonRpcResponse {
            jsonrpc: JsonRpcVersion2_0,
            id: id.clone(),
            result,
        })
        .into_response()
    };
    if single(&headers, "mcp-method") != Some(method) {
        return bad_request(ErrorData::header_mismatch("Mcp-Method mismatch", None));
    }
    let meta = &body["params"]["_meta"];
    let Ok(version) =
        ProtocolVersion::deserialize(&meta["io.modelcontextprotocol/protocolVersion"])
    else {
        return bad_request(ErrorData::invalid_params(
            "Missing protocol version metadata",
            None,
        ));
    };
    if single(&headers, "mcp-protocol-version") != Some(version.as_str()) {
        return bad_request(ErrorData::header_mismatch(
            "Mcp-Protocol-Version mismatch",
            None,
        ));
    }
    if version != VERSION {
        return bad_request(ErrorData::unsupported_protocol_version(version, &[VERSION]));
    }
    if !meta["io.modelcontextprotocol/clientCapabilities"].is_object() {
        return bad_request(ErrorData::invalid_params(
            "Missing client capabilities metadata",
            None,
        ));
    }
    match method {
        "events/list" => {
            if !body["params"]["cursor"].is_null() {
                return invalid("Unexpected list cursor");
            }
            return complete(json!({"events":[descriptor()]}));
        }
        "events/poll" | "events/stream" => {}
        _ => {
            return reject(
                Some(id),
                StatusCode::NOT_FOUND,
                ErrorData::new(ErrorCode::METHOD_NOT_FOUND, "Method not found", None),
            );
        }
    }
    let Ok(params) = Subscription::deserialize(&body["params"]) else {
        return invalid("Invalid subscription parameters");
    };
    if single(&headers, "mcp-name") != Some(&params.name) {
        return bad_request(ErrorData::header_mismatch("Mcp-Name mismatch", None));
    }
    if params.name != NAME {
        return reject(
            Some(id),
            StatusCode::OK,
            ErrorData::new(
                EVENT_NOT_FOUND,
                "Unknown event",
                Some(json!({"kind":"event"})),
            ),
        );
    }
    let filter = params.arguments;
    if filter
        .kind
        .as_ref()
        .is_some_and(|kind| !KINDS.contains(&kind.as_str()))
    {
        return invalid("Unknown browser event kind");
    }
    // An unrecognized cursor, including one issued before a restart, signals a gap.
    let cursor = params
        .cursor
        .map(|s| Uuid::parse_str(&s).unwrap_or_default());
    let mut log = events.subscribe();
    let mut batch = log.borrow_and_update().since(cursor);
    filter.select(&mut batch, params.max_age_ms);
    if method == "events/stream" {
        let heartbeat =
            Duration::from_millis(params.heartbeat_ms.unwrap_or(30_000).clamp(1000, 300_000));
        let push = Push {
            id,
            log,
            filter,
            batch,
            heartbeat,
        };
        return push.stream(cursor);
    }
    let limit = params.max_events.map_or(usize::MAX, NonZeroUsize::get);
    let more = batch.events.len() > limit;
    if more {
        batch.events.truncate(limit);
        batch.cursor = batch.events.back().unwrap().id;
    }
    complete(json!({
        "events":batch.events.into_iter().map(occurrence).collect::<Vec<_>>(),
        "cursor":batch.cursor.to_string(), "truncated":batch.reset, "hasMore":more,
        "nextPollMs":if more {0} else {2000}
    }))
}

struct Push {
    id: RequestId,
    log: watch::Receiver<Log>,
    filter: Filter,
    batch: Batch,
    heartbeat: Duration,
}

impl Push {
    fn notification(&self, method: &str, mut params: Value) -> Message {
        params["_meta"] = json!({"io.modelcontextprotocol/subscriptionId":self.id});
        let rpc = json!({"jsonrpc":"2.0","method":format!("notifications/events/{method}"),"params":params});
        Message::default().event("message").data(rpc.to_string())
    }

    fn active(&self, cursor: Uuid) -> Message {
        self.notification(
            "active",
            json!({
                "cursor": cursor.to_string(),
                "truncated": self.batch.reset,
                "heartbeatMs": self.heartbeat.as_millis()
            }),
        )
    }

    fn stream(self, cursor: Option<Uuid>) -> Response {
        // Do not acknowledge replay until each occurrence has gone out.
        let start = if self.batch.events.is_empty() {
            self.batch.cursor
        } else {
            cursor.expect("only a cursor can replay")
        };
        let first = self.active(start);
        let id = self.id.clone();
        let messages = stream::unfold(self, |mut push| async move {
            let message = push.next().await?;
            Some((message, push))
        });
        // A graceful end completes the originating JSON-RPC call. A disconnected
        // client simply drops the stream, including this final response.
        let done = stream::once(async move {
            let mut result = SubscriptionsListenResult::complete(id.clone());
            result.meta.set_server_info(server_info());
            let response = JsonRpcResponse {
                jsonrpc: JsonRpcVersion2_0,
                id,
                result,
            };
            Message::default()
                .event("message")
                .json_data(response)
                .expect("serializable subscription result")
        });
        let stream = stream::iter([first])
            .chain(messages)
            .chain(done)
            .map(Ok::<_, Infallible>);
        Sse::new(stream).into_response()
    }

    async fn next(&mut self) -> Option<Message> {
        // Changes outside the filter advance the position but never defer a heartbeat.
        let deadline = Instant::now() + self.heartbeat;
        loop {
            if let Some(event) = self.batch.events.pop_front() {
                let mut params = occurrence(event);
                params["cursor"] = json!(event.id.to_string());
                return Some(self.notification("event", params));
            }
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline) => {
                    let position = json!({"cursor": self.batch.cursor.to_string()});
                    return Some(self.notification("heartbeat", position));
                }
                changed = self.log.changed() => changed.ok()?,
            }
            self.batch = self.log.borrow_and_update().since(Some(self.batch.cursor));
            if self.batch.reset {
                return Some(self.active(self.batch.cursor));
            }
            self.filter.select(&mut self.batch, None);
        }
    }
}
