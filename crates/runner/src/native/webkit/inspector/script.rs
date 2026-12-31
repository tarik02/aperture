use std::time::Duration;

use browse_core::{
    Arg, CallOptions, DocumentId, DriverError, DriverResult, Eval, Evaluated, FrameId, JsError,
    Realm, Receiver, RemoteRef, Returns, TabDriver, World,
};
use serde_json::{Value, json};
use tokio::time::timeout;

use super::Inspector;

// libsoup limits complete WebSocket messages to 128 KiB, including two levels of JSON escaping.
const CHUNK: usize = 16 * 1024;

struct Context {
    target: String,
    realm: Realm,
    document: DocumentId,
    id: u64,
}

impl Context {
    fn check(&self, object: &RemoteRef) -> DriverResult<()> {
        if self.realm.frame != object.frame
            || self.realm.world != object.world
            || self.document != object.document
        {
            return Err(DriverError::Stale);
        }
        Ok(())
    }

    fn handle(&self, object: &Value) -> DriverResult<RemoteRef> {
        let token = object["objectId"].as_str().ok_or(DriverError::Stale)?;
        Ok(RemoteRef::new(
            self.realm.frame.clone(),
            self.realm.world,
            self.document,
            token,
        ))
    }

    fn argument(&self, arg: &Arg) -> DriverResult<Value> {
        Ok(match arg {
            Arg::Undefined => json!({}),
            Arg::Json(value) => json!({"value":value}),
            Arg::Ref(handle) => {
                self.check(handle)?;
                json!({"objectId":handle.token()})
            }
        })
    }
}

impl Inspector {
    async fn context(&self, realm: &Realm) -> DriverResult<Context> {
        let mut state = self.wire.tree.clone();
        let document = state
            .borrow()
            .frame(&realm.frame)
            .ok_or(DriverError::Stale)?
            .document;
        let ready = state.wait_for(|tree| {
            tree.contexts.contains_key(realm)
                || tree
                    .frame(&realm.frame)
                    .is_none_or(|frame| frame.document != document)
        });
        let tree = timeout(Duration::from_secs(2), ready)
            .await
            .map_err(|_| DriverError::Stale)?
            .map_err(|_| DriverError::Stale)?;
        if tree
            .frame(&realm.frame)
            .is_none_or(|frame| frame.document != document)
        {
            return Err(DriverError::Stale);
        }
        Ok(Context {
            target: tree.target.clone(),
            realm: realm.clone(),
            document,
            id: tree.contexts.get(realm).ok_or(DriverError::Stale)?.id,
        })
    }

    fn valid(&self, object: &RemoteRef) -> DriverResult<String> {
        let state = self.wire.tree.borrow();
        if state
            .frame(&object.frame)
            .is_none_or(|frame| frame.document != object.document)
        {
            return Err(DriverError::Stale);
        }
        Ok(state.target.clone())
    }

    async fn upload(&self, ctx: &Context, mut source: &str) -> DriverResult<RemoteRef> {
        let response = self
            .wire
            .request(
                &ctx.target,
                "Runtime.evaluate",
                json!({
                    "expression":"({code:''})", "contextId":ctx.id,
                }),
            )
            .await?;
        let holder = ctx.handle(&response["result"])?;
        while !source.is_empty() {
            let (part, rest) = source.split_at(source.floor_char_boundary(CHUNK));
            let result = self.wire.request(&ctx.target, "Runtime.callFunctionOn", json!({
                "objectId":holder.token(), "functionDeclaration":"function(s){ this.code += s }",
                "arguments":[{"value":part}],
            })).await;
            if let Err(error) = result {
                self.release(vec![holder]).await;
                return Err(error);
            }
            source = rest;
        }
        Ok(holder)
    }

    async fn result(&self, ctx: &Context, mut response: Value, source: &str) -> Eval {
        if response.get("wasThrown").and_then(Value::as_bool) == Some(true) {
            let object = &response["result"];
            let name = object["className"].as_str().map(str::to_owned);
            let is_compile_syntax_error =
                if name.as_deref() == Some("SyntaxError") && source.len() <= CHUNK {
                    let parsed = self
                        .wire
                        .request(&ctx.target, "Runtime.parse", json!({"source":source}))
                        .await?;
                    parsed["result"].as_str().is_some_and(|kind| kind != "none")
                } else {
                    false
                };
            let error = JsError {
                name,
                message: object["description"]
                    .as_str()
                    .or_else(|| object["value"].as_str())
                    .unwrap_or("JavaScript threw")
                    .to_owned(),
                thrown: object.get("value").cloned(),
                is_compile_syntax_error,
                ..JsError::default()
            };
            if let Ok(handle) = ctx.handle(object) {
                self.release(vec![handle]).await;
            }
            return Ok(Err(Box::new(error)));
        }
        let object = &mut response["result"];
        if object.get("objectId").is_none() {
            return Ok(Ok(Evaluated::Json(object["value"].take())));
        }
        let handle = ctx.handle(object)?;
        self.valid(&handle)?;
        Ok(Ok(if object["subtype"] == "node" {
            Evaluated::Node(handle)
        } else {
            Evaluated::Object(handle)
        }))
    }

    pub(super) async fn evaluate_script(
        &self,
        realm: &Realm,
        expression: &str,
        opts: CallOptions,
    ) -> Eval {
        let ctx = self.context(realm).await?;
        let by_value = opts.returns == Returns::Json;
        let mut response = if expression.len() > CHUNK {
            let holder = self.upload(&ctx, expression).await?;
            let result = self.wire.request(&ctx.target, "Runtime.callFunctionOn", json!({
                "objectId":holder.token(), "functionDeclaration":"function(){return (0,eval)(this.code)}",
                "returnByValue":by_value && !opts.await_promise, "emulateUserGesture":opts.user_activation,
            })).await;
            self.release(vec![holder]).await;
            result?
        } else {
            self.wire.request(&ctx.target, "Runtime.evaluate", json!({
                "expression":expression, "contextId":ctx.id, "returnByValue":by_value && !opts.await_promise,
                "emulateUserGesture":opts.user_activation,
            })).await?
        };
        if opts.await_promise
            && response["wasThrown"] != true
            && response["result"]["objectId"].is_string()
        {
            let handle = ctx.handle(&response["result"])?;
            if response["result"]["className"] == "Promise" {
                let awaited = self
                    .wire
                    .request(
                        &ctx.target,
                        "Runtime.awaitPromise",
                        json!({
                            "promiseObjectId":handle.token(), "returnByValue":by_value,
                        }),
                    )
                    .await;
                self.release(vec![handle]).await;
                response = awaited?;
            } else if by_value {
                let value = self.wire.request(&ctx.target, "Runtime.callFunctionOn", json!({
                    "objectId":handle.token(), "functionDeclaration":"function(){return this}", "returnByValue":true,
                })).await;
                self.release(vec![handle]).await;
                response = value?;
            }
        }
        self.result(&ctx, response, expression).await
    }

    pub(super) async fn call_function(
        &self,
        on: &Receiver,
        function: &str,
        args: &[Arg],
        opts: CallOptions,
    ) -> Eval {
        let realm = match on {
            Receiver::Ref(object) => Realm {
                frame: object.frame.clone(),
                world: object.world,
            },
            Receiver::Global(realm) => realm.clone(),
        };
        let ctx = self.context(&realm).await?;
        let mut arguments = args
            .iter()
            .map(|arg| ctx.argument(arg))
            .collect::<DriverResult<Vec<_>>>()?;
        let receiver = match on {
            Receiver::Ref(object) => {
                ctx.check(object)?;
                object.clone()
            }
            Receiver::Global(_) => {
                let global = self
                    .wire
                    .request(
                        &ctx.target,
                        "Runtime.evaluate",
                        json!({"expression":"this","contextId":ctx.id}),
                    )
                    .await?;
                ctx.handle(&global["result"])?
            }
        };
        let source = format!("({function}\n)");
        let mut release = Vec::new();
        let declaration = if function.len() > CHUNK {
            let holder = self.upload(&ctx, &source).await?;
            arguments.insert(0, json!({"objectId":holder.token()}));
            release.push(holder);
            "function(holder,...args){return (0,eval)(holder.code).apply(this,args)}"
        } else {
            function
        };
        let response = self.wire.request(&ctx.target, "Runtime.callFunctionOn", json!({
            "functionDeclaration":declaration,"arguments":arguments,"objectId":receiver.token(),
            "awaitPromise":opts.await_promise,"returnByValue":opts.returns == Returns::Json,
            "emulateUserGesture":opts.user_activation,
        })).await;
        if matches!(on, Receiver::Global(_)) {
            release.push(receiver);
        }
        self.release(release).await;
        self.result(&ctx, response?, &source).await
    }

    pub(super) async fn release_handles(&self, handles: Vec<RemoteRef>) {
        for handle in handles {
            if let Ok(target) = self.valid(&handle) {
                let _ = self
                    .wire
                    .request(
                        &target,
                        "Runtime.releaseObject",
                        json!({"objectId":handle.token()}),
                    )
                    .await;
            }
        }
    }

    async fn document(&self, target: &str) -> DriverResult<()> {
        if !self.wire.tree.borrow().has_document {
            self.wire
                .request(target, "DOM.getDocument", json!({}))
                .await?;
        }
        Ok(())
    }

    async fn node_id(&self, node: &RemoteRef) -> DriverResult<u64> {
        let target = self.valid(node)?;
        let result = self
            .wire
            .request(&target, "DOM.requestNode", json!({"objectId":node.token()}))
            .await?;
        self.valid(node)?;
        result["nodeId"]
            .as_u64()
            .filter(|id| *id != 0)
            .ok_or(DriverError::Stale)
    }

    pub(super) async fn adopt_node(
        &self,
        node: &RemoteRef,
        world: World,
    ) -> DriverResult<RemoteRef> {
        if node.world == world {
            self.valid(node)?;
            return Ok(node.clone());
        }
        if world != World::Main {
            return Err(DriverError::Unsupported(
                "adopting into an isolated WebKit world",
            ));
        }
        let ctx = self
            .context(&Realm {
                frame: node.frame.clone(),
                world,
            })
            .await?;
        let _lock = self.wire.dom.lock().await;
        self.document(&ctx.target).await?;
        let id = self.node_id(node).await?;
        let result = self
            .wire
            .request(&ctx.target, "DOM.resolveNode", json!({"nodeId":id}))
            .await?;
        self.valid(node)?;
        ctx.handle(&result["object"])
    }

    async fn child(&self, node: &RemoteRef) -> DriverResult<Option<FrameId>> {
        let id = self.node_id(node).await?;
        let tree = self.wire.tree.borrow();
        Ok(tree
            .owners
            .get(&id)
            .filter(|child| {
                tree.frame(child)
                    .is_some_and(|frame| frame.parent.as_ref() == Some(&node.frame))
            })
            .cloned())
    }

    pub(super) async fn content(&self, node: &RemoteRef) -> DriverResult<Option<FrameId>> {
        let _lock = self.wire.dom.lock().await;
        let target = self.valid(node)?;
        self.document(&target).await?;
        self.child(node).await
    }

    pub(super) async fn owner(&self, id: &FrameId) -> DriverResult<RemoteRef> {
        let frame = self
            .wire
            .tree
            .borrow()
            .frame(id)
            .and_then(|frame| frame.parent.clone())
            .ok_or(DriverError::Stale)?;
        let realm = Realm {
            frame,
            world: World::Isolated,
        };
        let opts = CallOptions {
            returns: Returns::Ref,
            ..Default::default()
        };
        let list = self.evaluate(&realm, r#"(() => {
            const nodes = [], roots = [document];
            for (const root of roots) {
                nodes.push(...root.querySelectorAll('iframe, frame'));
                for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
            }
            return nodes;
        })()"#, opts).await?;
        let Ok(Evaluated::Object(list)) = list else {
            return Err(DriverError::Stale);
        };
        let result = self.owner_in_list(id, &list).await;
        self.release(vec![list]).await;
        result
    }

    async fn owner_in_list(&self, frame: &FrameId, list: &RemoteRef) -> DriverResult<RemoteRef> {
        let _lock = self.wire.dom.lock().await;
        let target = self.valid(list)?;
        self.document(&target).await?;
        let opts = CallOptions {
            returns: Returns::Ref,
            ..Default::default()
        };
        for index in 0u32.. {
            let item = self
                .call(
                    &Receiver::Ref(list.clone()),
                    "function(i){return this[i]}",
                    &[Arg::Json(json!(index))],
                    opts,
                )
                .await?;
            let Ok(Evaluated::Node(node)) = item else {
                break;
            };
            let child = self.child(&node).await;
            if matches!(&child, Ok(Some(id)) if id == frame) {
                return Ok(node);
            }
            self.release(vec![node]).await;
            child?;
        }
        Err(DriverError::Stale)
    }
}
