use async_trait::async_trait;
use base64::{Engine as _, prelude::BASE64_STANDARD};
use browse_core::{
    BodyKind, CallOptions, CaptureDriver, ConsoleEntry, ConsoleEvent, DriverError, DriverResult,
    Evaluated, FrameId, Image, ImageFormat, NetworkEvent, NetworkOptions, NetworkRequest, Realm,
    Rect, RequestId, ResponseHead, Screenshot, ScreenshotArea, Subscription, TabDriver, Viewport,
    World,
    image::{decode_png, encode_png, resample},
};
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc};

use super::{Events, Inspector};

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn headers(head: &Value) -> Vec<(String, String)> {
    head["headers"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(key, value)| (key.clone(), text(value)))
        .collect()
}

fn response(id: RequestId, head: &Value) -> NetworkEvent {
    NetworkEvent::Response {
        id,
        head: ResponseHead {
            status: head["status"].as_i64().unwrap_or_default(),
            status_text: text(&head["statusText"]),
            headers: headers(head),
            mime_type: head["mimeType"].as_str().map(str::to_owned),
        },
        committed: false,
    }
}

fn finished(id: RequestId, size: usize) -> NetworkEvent {
    NetworkEvent::Finished {
        id,
        body_size: size,
        request_headers: None,
        response_headers: None,
    }
}

impl Events {
    pub(super) fn capture(&self, target: &str, method: &str, params: &Value) {
        if method == "Console.messageAdded" {
            let msg = &params["message"];
            let _ = self.console.send(ConsoleEvent::Entry(ConsoleEntry {
                kind: text(&msg["level"]),
                text: text(&msg["text"]),
                source: msg["source"].as_str().map(str::to_owned),
                target: None,
                url: msg["url"].as_str().map(str::to_owned),
                line: msg["line"].as_i64(),
            }));
            return;
        }
        if self.network.receiver_count() == 0 {
            return;
        }
        let Some(raw) = params["requestId"].as_str() else {
            return;
        };
        let id = RequestId::from(format!("{target}:{raw}"));
        let event = match method {
            "Network.requestWillBeSent" => {
                let request = &params["request"];
                let redirect_of = params.get("redirectResponse").map(|redirect| {
                    let _ = self.network.send(response(id.clone(), redirect));
                    let _ = self.network.send(finished(id.clone(), 0));
                    text(&redirect["url"])
                });
                let post_data = request["postData"].as_str().map(str::to_owned);
                NetworkEvent::Request(NetworkRequest {
                    id,
                    redirect_of,
                    frame: params["frameId"].as_str().map(FrameId::from),
                    url: text(&request["url"]),
                    method: text(&request["method"]),
                    headers: headers(request),
                    resource_type: text(&params["type"]),
                    has_body: post_data.is_some(),
                    post_data,
                })
            }
            "Network.responseReceived" => response(id, &params["response"]),
            "Network.loadingFinished" => {
                let size = params["metrics"]["responseBodyDecodedSize"]
                    .as_u64()
                    .unwrap_or_default();
                finished(id, size as usize)
            }
            "Network.loadingFailed" => NetworkEvent::Failed {
                id,
                error: text(&params["errorText"]),
                request_headers: None,
            },
            _ => return,
        };
        let _ = self.network.send(event);
    }
}

async fn subscribe<T: Clone + Send + 'static>(
    wire: super::wire::Client,
    enable: &'static str,
    disable: &'static str,
    mut source: broadcast::Receiver<T>,
    lagged: fn(u64) -> Option<T>,
) -> DriverResult<Subscription<T>> {
    let (tx, rx) = mpsc::channel(128);
    let task = tokio::spawn(async move {
        loop {
            let event = match source.recv().await {
                Ok(event) => event,
                Err(broadcast::error::RecvError::Lagged(count)) => match lagged(count) {
                    Some(event) => event,
                    None => continue,
                },
                Err(broadcast::error::RecvError::Closed) => return,
            };
            if tx.send(event).await.is_err() {
                return;
            }
        }
    });
    let cleanup = wire.clone();
    let subscription = Subscription::bounded(
        rx,
        Some(task.abort_handle()),
        Some(Box::new(move || {
            Box::pin(async move {
                let _ = task.await;
                let target = cleanup.tree.borrow().target.clone();
                let _ = cleanup.request(&target, disable, json!({})).await;
            })
        })),
    );
    let target = wire.tree.borrow().target.clone();
    wire.request(&target, enable, json!({})).await?;
    Ok(subscription)
}

#[async_trait]
impl CaptureDriver for Inspector {
    async fn console(&self) -> DriverResult<Subscription<ConsoleEvent>> {
        subscribe(
            self.wire.clone(),
            "Console.enable",
            "Console.disable",
            self.events.console.subscribe(),
            |_| None,
        )
        .await
    }

    async fn network(&self, _: NetworkOptions) -> DriverResult<Subscription<NetworkEvent>> {
        subscribe(
            self.wire.clone(),
            "Network.enable",
            "Network.disable",
            self.events.network.subscribe(),
            |n| Some(NetworkEvent::Lagged(n)),
        )
        .await
    }

    async fn body(&self, request: &RequestId, kind: BodyKind) -> DriverResult<Option<Vec<u8>>> {
        if kind == BodyKind::Request {
            return Ok(None);
        }
        let (target, id) = request.as_str().split_once(':').ok_or(DriverError::Stale)?;
        let result = self
            .wire
            .request(target, "Network.getResponseBody", json!({"requestId":id}))
            .await?;
        let Some(body) = result["body"].as_str() else {
            return Ok(None);
        };
        Ok(Some(if result["base64Encoded"] == true {
            decode(body)?
        } else {
            body.as_bytes().to_vec()
        }))
    }
}

fn decode(data: &str) -> DriverResult<Vec<u8>> {
    BASE64_STANDARD
        .decode(data)
        .map_err(|error| DriverError::Protocol(error.to_string()))
}

impl Inspector {
    pub(super) async fn metrics(&self) -> DriverResult<Viewport> {
        let realm = Realm {
            frame: self.main().await?.id,
            world: World::Isolated,
        };
        let expression = r#"(() => {
            const viewport = visualViewport, root = document.documentElement, body = document.body;
            return [viewport?.pageLeft ?? scrollX, viewport?.pageTop ?? scrollY,
                viewport?.width ?? innerWidth, viewport?.height ?? innerHeight,
                root?.clientWidth ?? innerWidth, root?.clientHeight ?? innerHeight,
                Math.max(root?.scrollWidth ?? 0, body?.scrollWidth ?? 0, innerWidth),
                Math.max(root?.scrollHeight ?? 0, body?.scrollHeight ?? 0, innerHeight), devicePixelRatio];
        })()"#;
        let Ok(Evaluated::Json(value)) = self
            .evaluate(&realm, expression, CallOptions::default())
            .await?
        else {
            return Err(DriverError::Stale);
        };
        let [
            page_x,
            page_y,
            width,
            height,
            layout_width,
            layout_height,
            content_width,
            content_height,
            device_pixel_ratio,
        ]: [f64; 9] =
            serde_json::from_value(value).map_err(|err| DriverError::Protocol(err.to_string()))?;
        Ok(Viewport {
            page_x,
            page_y,
            width,
            height,
            layout_width: Some(layout_width),
            layout_height: Some(layout_height),
            content_width,
            content_height,
            device_pixel_ratio,
            page_zoom: 1.0,
        })
    }

    pub(super) async fn snapshot(&self, shot: Screenshot) -> DriverResult<Image> {
        let target = self.wire.tree.borrow().target.clone();
        let (rect, origin) = match shot.area {
            ScreenshotArea::Viewport => {
                let viewport = self.metrics().await?;
                (
                    Rect {
                        x: 0.,
                        y: 0.,
                        width: viewport.width,
                        height: viewport.height,
                    },
                    "Viewport",
                )
            }
            ScreenshotArea::Clip { rect, .. } => (rect, "Page"),
        };
        let response = self
            .wire
            .request(
                &target,
                "Page.snapshotRect",
                json!({
                    "x":rect.x.floor() as i32, "y":rect.y.floor() as i32,
                    "width":rect.width.ceil() as i32,"height":rect.height.ceil() as i32,
                    "coordinateSystem":origin,
                }),
            )
            .await?;
        let png = response["dataURL"]
            .as_str()
            .and_then(|data| data.strip_prefix("data:image/png;base64,"))
            .ok_or_else(|| DriverError::Protocol("WebKit returned no snapshot".into()))?;
        let mut bytes = decode(png)?;
        if (shot.scale - 1.).abs() > 0.001 && shot.scale > 0. {
            let image = decode_png(&bytes)?;
            let scale = |size| (f64::from(size) * shot.scale).round().max(1.) as u32;
            bytes = encode_png(&resample(&image, scale(image.width), scale(image.height)))?;
        }
        let note = (shot.format != ImageFormat::Png)
            .then(|| format!("WebKit returned PNG (asked for {})", shot.format.name()));
        Ok(Image {
            bytes,
            format: ImageFormat::Png,
            note,
        })
    }
}
