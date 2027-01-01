//! The tools that are the session's own: its tabs, and its recordings.

use std::{sync::Arc, time::Duration};

use anyhow::{Context, bail};
use aperture_compositor::Viewport;
use async_trait::async_trait;
use browse_core::{Content, TabInfo, TabOptions, Tool, ToolContext, ToolOutput, ToolSpec};
use browse_page::{TabPage, human::Point, input::Input};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{sync::watch, time::timeout};

use super::{
    amend::{AUTO_CLOSE_AFTER, KEEP_OPEN, auto_close_after},
    tab::TabSession,
};
use crate::{
    idle::{self, Ask, IdleTabs},
    live::record::{Pointer, Recordings},
    pace::{Pace, Paced},
    pages::Pages,
    targets::{self, Mode, Target},
};

/// The session's tabs: which there are, opening one, closing one, and how one is shown.
pub(super) struct TabsTool {
    pub page_mode: bool,
    pub targets: tokio::sync::watch::Receiver<Vec<Target>>,
    pub shown: targets::Tabs,
    pub pages: Pages,
    pub idle: IdleTabs,
}

impl TabsTool {
    pub(super) fn described() -> ToolSpec {
        ToolSpec {
            name: "tabs".into(),
            description: "The session's tabs. `list` (the default) gives each tab's number, \
                DevTools target id, url, title, viewport, and how its pages are shown: its \
                `mode` (`auto`, `desktop` or `mobile`), whether that is `mobile` now, and \
                whether its viewport is `own_size`, and `auto_close`: how many seconds the \
                tab may sit unused before it closes by itself (`after`), how many are left \
                (`left`), and whether its time runs now (`running`), which it does unless \
                a person watches or holds the tab; none for a tab that stays open. \
                `new` opens one, at `url` when given, and returns it; `close` closes `tab`. \
                Only Chromium supports `mode` and `phone`, including on `new`. \
                `new` takes `mode`, and `width` x `height` at `scale`, as the actions of those \
                names do, for the tab to be so before its page is asked for. A tab opened for \
                a person who uses a phone takes `phone`, in place of a `mode`: it is a \
                phone's until someone holds it from something else. \
                A tab you open closes by itself once it sat unused for the session's own \
                time, or for `autoCloseAfter` seconds; `keepOpen` keeps it open. \
                `auto_close` gives `tab` such a time, from now: `autoCloseAfter`, \
                `keepOpen`, or neither for the session's own. Ask for more only where a task \
                waits on a tab longer. \
                `viewport` gives `tab` a size of its own: `width` x `height` CSS px, at \
                `scale` device pixels to one (kept when left out). A tab otherwise takes \
                the size of the window of whoever holds it; one with its own size keeps it \
                while people only watch, until someone holds the tab and sizes it. Tabs its \
                pages open come at the same size. `viewport` without `width` and `height` \
                gives the size back: the tab gets the session's first size, and whoever holds \
                or watches it sizes it from there. \
                `mode` sets `tab`'s `mode`: `mobile` shows its pages as on a phone (a phone's \
                user agent and client hints, touch, a phone's viewport), `desktop` as on a \
                desktop, and either stays until it is set again. With `auto`, the default, \
                the tab is shown as on whatever device the person who last took it over \
                uses, and nothing changes while people only watch: set `desktop` or \
                `mobile` for a tab that has to stay one. The page loads again when its tab \
                comes to be shown another way, unless `reload` is false."
                .into(),
            output_schema: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "new", "close", "mode", "viewport", "auto_close"] },
                    "url": { "type": "string", "description": "new: the page to open." },
                    "tab": {
                        "type": ["integer", "string"],
                        "description": "close, mode, viewport, auto_close: the tab's number or target id.",
                    },
                    "autoCloseAfter": auto_close_after(),
                    "keepOpen": { "type": "boolean", "description": KEEP_OPEN },
                    "width": { "type": "integer", "description": "viewport, new: CSS px, 64 to 4096." },
                    "height": { "type": "integer", "description": "viewport, new: CSS px, 64 to 4096." },
                    "scale": { "type": "number", "description": "viewport, new: device pixels to a CSS px, 0.5 to 4." },
                    "mode": { "type": "string", "enum": ["auto", "desktop", "mobile"] },
                    "phone": { "type": "boolean", "description": "new: whoever the tab is for uses a phone." },
                    "reload": { "type": "boolean", "description": "mode: load the page again (default true)." },
                },
            }),
        }
    }
}

#[async_trait]
impl Tool for TabsTool {
    fn spec(&self) -> ToolSpec {
        Self::described()
    }

    async fn call(&self, ctx: ToolContext, args: Value) -> anyhow::Result<ToolOutput> {
        let targets = |tabs: Vec<TabInfo>| {
            let shown = self.targets.borrow();
            let listed: Vec<Value> = tabs
                .into_iter()
                .map(|tab| {
                    let target = shown
                        .iter()
                        .find(|target| Some(&target.id) == tab.chosen.as_ref());
                    json!({
                        "tab": tab.tab,
                        "target": tab.chosen,
                        "url": tab.url,
                        "title": tab.title,
                        "mode": target.map(|target| target.mode),
                        "mobile": target.map(|target| target.mobile),
                        "viewport": target.map(|target| json!({
                            "width": target.width,
                            "height": target.height,
                            "scale": target.scale,
                        })),
                        "own_size": target.map(|target| target.own),
                        "auto_close": u32::try_from(tab.tab)
                            .ok()
                            .and_then(|tab| self.idle.of(tab))
                            .map(|countdown| json!({
                                "after": countdown.after.as_secs(),
                                "left": countdown.left_at(tokio::time::Instant::now()).as_secs(),
                                "running": countdown.closes_at.is_some(),
                            })),
                    })
                })
                .collect();
            ToolOutput::text(Value::from(listed).to_string())
        };
        #[derive(Deserialize)]
        struct Asked {
            action: Option<String>,
            url: Option<String>,
            mode: Option<Mode>,
            phone: Option<bool>,
            reload: Option<bool>,
            width: Option<u32>,
            height: Option<u32>,
            scale: Option<f64>,
        }
        let asked: Asked = serde_json::from_value(args.clone()).context("invalid arguments")?;
        match asked.action.as_deref().unwrap_or("list") {
            "list" => Ok(targets(ctx.browser.tabs().await?)),
            "new" => {
                anyhow::ensure!(
                    self.page_mode || (asked.mode.is_none() && asked.phone.is_none()),
                    "page mode requires Chromium"
                );
                let options = TabOptions::from_args(&args)?;
                let tab = ctx.browser.open_tab(asked.url.as_deref(), &options).await?;
                Ok(targets(vec![tab]))
            }
            "close" => {
                let tab = browse_core::require_tab(&args)?;
                ctx.browser.close_tab(tab).await?;
                Ok(ToolOutput::text(format!("closed tab {tab}")))
            }
            "mode" => {
                let tab = browse_core::require_tab(&args)?;
                let mode = asked
                    .mode
                    .context("pass the `mode`: auto, desktop or mobile")?;
                anyhow::ensure!(self.page_mode, "page mode requires Chromium");
                let tabs = ctx.browser.tabs().await?;
                let named = tabs.into_iter().find(|listed| listed.tab == tab);
                let target = named.and_then(|tab| tab.chosen).context("no such tab")?;
                let reload = asked.reload.unwrap_or(true);
                anyhow::ensure!(
                    self.shown.set_mode(&target, mode, None, reload),
                    "no such tab"
                );
                // What the tab is by now, which is told a moment after it is set.
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                let tabs = ctx.browser.tabs().await?;
                Ok(targets(
                    tabs.into_iter()
                        .filter(|listed| listed.tab == tab)
                        .collect(),
                ))
            }
            "viewport" => {
                let tab = browse_core::require_tab(&args)?;
                let tabs = ctx.browser.tabs().await?;
                let named = tabs.iter().find(|listed| listed.tab == tab);
                let target = named
                    .and_then(|tab| tab.chosen.clone())
                    .context("no such tab")?;
                let size = match (asked.width, asked.height) {
                    (Some(width), Some(height)) => Some(Viewport {
                        width,
                        height,
                        scale: asked.scale.unwrap_or(f64::NAN),
                    }),
                    (None, None) => None,
                    _ => bail!("pass both `width` and `height`, or neither to give the size back"),
                };
                sized(&self.targets, &self.shown, &self.pages, &target, size).await?;
                Ok(targets(
                    tabs.into_iter()
                        .filter(|listed| listed.tab == tab)
                        .collect(),
                ))
            }
            "auto_close" => {
                let tab = browse_core::require_tab(&args)?;
                let tab = u32::try_from(tab).context("no such tab")?;
                anyhow::ensure!(
                    self.targets.borrow().iter().any(|target| target.tab == tab),
                    "no tab {tab}; `tabs` lists the tabs there are"
                );
                let keep_open = args["keepOpen"] == json!(true);
                let asked = match args[AUTO_CLOSE_AFTER].as_u64() {
                    _ if keep_open => Ask::Never,
                    Some(seconds) if seconds > 0 => Ask::After(Duration::from_secs(seconds)),
                    Some(_) => bail!("{AUTO_CLOSE_AFTER} is a whole number of seconds, 1 or more"),
                    None => Ask::Default,
                };
                let note = self.idle.ask(tab, asked);
                let said = match (note, self.idle.after(tab)) {
                    (Some(note), _) => note,
                    (None, Some(after)) => format!(
                        "tab {tab} closes by itself once it sat unused for {}",
                        idle::spoken(after)
                    ),
                    (None, None) => format!("tab {tab} stays open until it is closed"),
                };
                Ok(ToolOutput::text(said))
            }
            other => {
                bail!("unknown action {other}; use list, new, close, mode, viewport or auto_close")
            }
        }
    }
}

/// `browse`'s `emulate`, with the same viewport as `tabs` for input and recordings.
pub(super) struct EmulateTool {
    pub inner: Arc<dyn Tool>,
    pub targets: watch::Receiver<Vec<Target>>,
    pub shown: targets::Tabs,
    pub pages: Pages,
}

impl EmulateTool {
    pub(super) fn described(inner: ToolSpec) -> ToolSpec {
        let description = inner.description.replace(
            "viewport { width, height, deviceScaleFactor, mobile } (or \"reset\")",
            "viewport { width, height, deviceScaleFactor } (or \"reset\")",
        );
        let mut schema = inner.input_schema;
        if let Some(viewport) = schema.pointer_mut("/properties/viewport/anyOf/1/properties")
            && let Some(viewport) = viewport.as_object_mut()
        {
            viewport.remove("mobile");
        }
        ToolSpec {
            description: format!(
                "{description} `viewport` resizes the tab itself, as `tabs` `viewport` does: \
                 the page, its screenshots, recordings and the input given to it all get \
                 width x height CSS px, at deviceScaleFactor device pixels to one (0 or left \
                 out keeps the tab's), and keep it while people only watch. \"reset\" gives \
                 the size back. On Chromium, a phone's page is `tabs` `mode` `mobile`."
            ),
            output_schema: None,
            input_schema: schema,
            ..inner
        }
    }
}

#[async_trait]
impl Tool for EmulateTool {
    fn spec(&self) -> ToolSpec {
        Self::described(self.inner.spec())
    }

    async fn call(&self, ctx: ToolContext, mut args: Value) -> anyhow::Result<ToolOutput> {
        let Some(viewport) = args
            .as_object_mut()
            .and_then(|args| args.remove("viewport"))
            .filter(|viewport| !viewport.is_null())
        else {
            return self.inner.call(ctx, args).await;
        };
        let size = match &viewport {
            Value::String(reset) if reset == "reset" => None,
            Value::Object(asked) => {
                let side = |key: &str| {
                    asked
                        .get(key)
                        .and_then(Value::as_u64)
                        .filter(|side| (1..=10_000).contains(side))
                        .map(|side| side as u32)
                        .with_context(|| {
                            format!("viewport {key} must be a whole number of CSS pixels from 1 to 10000")
                        })
                };
                if asked.get("mobile").and_then(Value::as_bool) == Some(true) {
                    bail!(
                        "viewport mobile is not taken: only Chromium offers mobile emulation, via `tabs` `mode` `mobile`"
                    );
                }
                let scale = match asked.get("deviceScaleFactor") {
                    None | Some(Value::Null) => f64::NAN,
                    Some(scale) => scale
                        .as_f64()
                        .filter(|scale| (0.0..=10.0).contains(scale))
                        .context(
                            "viewport deviceScaleFactor must be a number from 0 (the tab's) to 10",
                        )?,
                };
                Some(Viewport {
                    width: side("width")?,
                    height: side("height")?,
                    scale: if scale > 0.0 { scale } else { f64::NAN },
                })
            }
            other => bail!("viewport must be {{ width, height }} or \"reset\"; got {other}"),
        };
        let tab = browse_core::require_tab(&args)?;
        let tabs = ctx.browser.tabs().await?;
        let named = tabs.into_iter().find(|listed| listed.tab == tab);
        let target = named.and_then(|tab| tab.chosen).context("no such tab")?;
        let target = sized(&self.targets, &self.shown, &self.pages, &target, size).await?;
        let given = json!({
            "width": target.width,
            "height": target.height,
            "deviceScaleFactor": target.scale,
            "own_size": target.own,
        });
        let more = args.as_object().is_some_and(|args| {
            args.iter()
                .any(|(key, value)| key != "tab" && !value.is_null())
        });
        if !more {
            return Ok(ToolOutput::text(
                json!({ "applied": { "viewport": given } }).to_string(),
            ));
        }
        let mut output = self.inner.call(ctx, args).await?;
        let text = json!({ "viewport": given }).to_string();
        output.content.insert(0, Content::Text { text });
        Ok(output)
    }
}

/// Gives the target a size of its own, or with none gives its size back, and waits until
/// its window has it. A `size` of no finite scale keeps the scale the target has.
pub(super) async fn sized(
    targets: &watch::Receiver<Vec<Target>>,
    shown: &targets::Tabs,
    pages: &Pages,
    target: &str,
    size: Option<Viewport>,
) -> anyhow::Result<Target> {
    let page = match size {
        Some(size) => {
            let scale = size.scale.is_finite().then_some(size.scale);
            shown.resize(target, size.width, size.height, scale, None)
        }
        None => shown.unsize(target),
    };
    let page = page.context("no such tab")?;
    let mut targets = targets.clone();
    // The window takes the size a moment after it is given.
    let has = |all: &[Target]| {
        all.iter()
            .find(|shown| shown.id == target)
            .filter(|shown| {
                shown.own == size.is_some()
                    && (shown.width, shown.height) == (page.width, page.height)
                    && (shown.scale - page.scale).abs() < 1e-6
            })
            .cloned()
    };
    timeout(Duration::from_secs(5), async {
        let target = {
            let all = targets.wait_for(|all| has(all).is_some()).await?;
            has(&all).context("no such tab")?
        };
        pages.wait_for_size(&target).await?;
        Ok(target)
    })
    .await
    .context("the tab did not take the size in time")?
}

/// Recordings of a tab, as files of the session, and what their edits show.
pub(super) struct RecordingTool(pub Recordings);

impl RecordingTool {
    pub(super) fn described() -> ToolSpec {
        ToolSpec {
            name: "recording".into(),
            description: "Record a tab to a video file of the session, and say what the edited \
                video shows. `start` records `tab` (the newest tab when left out) from now on, \
                and returns the recording's `id`. The edit draws the recorded cursor over \
                the picture. The `pace` tool controls how the pointer moves. While it runs: `caption` \
                shows `text`; `focus` zooms on a `rect`, a `selector`'s element or the \
                `pointer` until `reset_focus`. With a `selector`, the pointer travels to the \
                element before the zoom starts. `attention` circles the pointer around `x`,`y` \
                or a `selector`; `retarget` has recording `id` go on with another `tab`, which \
                a recording started with `follow` does by itself for the tab a tool acts \
                on. `mark` names this point `name`; `speed` plays the edit `speed` times \
                faster from now until `speed` is asked again (1 to play on as it was), or \
                from mark `from` to mark `to` (or now); `discard` leaves the stretch from \
                mark `from` to mark `to` (or now) out of the edit, as after a failed \
                attempt, so the take goes on without it. Captions and zooms of a discarded \
                stretch are dropped. `stop` ends recording `id` and returns its raw video and journal at once; \
                the edit is made after, cut as `capture`, `idle`, `idle_by`, `ripple`, \
                `burst` and `motion_threshold` say, and as marks, speeds and discards say and at `fps` frames a second, and `status` tells when \
                its `edit` is `finished`, where the edited video is and what `options` made \
                it. `edit` makes the edit \
                of a stopped recording `id` again with other of those options, from the same \
                raw video: it takes the place of the edit before once it is made, and is \
                refused while an edit of the recording is being made, and for a recording \
                whose raw video is gone. `list` gives every recording. Annotations name the \
                recording by `id` when several run."
                .into(),
            output_schema: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "start", "caption", "focus", "reset_focus", "attention", "mark",
                            "speed", "discard", "retarget", "stop", "edit",
                            "status", "list",
                        ],
                    },
                    "tab": {
                        "type": ["integer", "string"],
                        "description": "start: the tab's number or target id.",
                    },
                    "id": { "type": "string", "description": "The recording's id." },
                    "follow": {
                        "type": "boolean",
                        "description": "start: go on with whichever tab a tool acts on, in the same video.",
                    },
                    "capture": {
                        "type": "string",
                        "enum": ["continuous", "bursts"],
                        "description": "stop, edit: continuous (default), or bursts, which keeps only the stretches around what you did.",
                    },
                    "idle": {
                        "type": "string",
                        "enum": ["cut", "speed"],
                        "description": "stop, edit: remove, or fast-forward, the stretches in which nothing happens. Continuous capture only.",
                    },
                    "idle_by": {
                        "type": "string",
                        "enum": ["motion", "actions"],
                        "description": "stop, edit, with idle: what tells that nothing happens. motion (default): the picture stands still. actions: no input, navigation, caption, focus or attention, whatever the picture does (calls that only read or wait, as wait_for, snapshot, screenshot and eval, are none), for a take paced by your actions, in which spinners and streaming text would count as activity and the pauses between your calls would stay.",
                    },
                    "ripple": { "type": "boolean", "description": "stop, edit: mark clicks with a ripple." },
                    "motion_threshold": {
                        "type": "number",
                        "description": "stop, edit: the share of the picture, 0 to 1, that must change for something to have happened (default 0.0002). Lower it to keep subtle changes from being cut as idle.",
                    },
                    "fps": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 60,
                        "description": "stop, edit: the edited video's frames a second, 1 to 60 (default 60, which is the most the raw video has).",
                    },
                    "burst": {
                        "type": "object",
                        "description": "stop, edit: burst sizes in ms: lead_ms, tail_ms, settle_ms, max_tail_ms.",
                    },
                    "cuts": {
                        "type": "array",
                        "description": "stop, edit: stretches to cut after the take, kept with the edit's options. Each {action: discard|speed|trim, from, to, speed}: from and to are a mark's name or ms of the raw video (the start and the end when left out); discard leaves the stretch out, speed plays it `speed` (1 to 32) times faster, trim keeps it alone.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "action": { "type": "string", "enum": ["discard", "speed", "trim"] },
                                "from": { "type": ["string", "integer"] },
                                "to": { "type": ["string", "integer"] },
                                "speed": { "type": "number" },
                            },
                            "required": ["action"],
                        },
                    },
                    "text": { "type": "string", "description": "caption: the text, up to 200 characters." },
                    "duration_ms": {
                        "type": "integer",
                        "description": "caption: how long it shows (default 3000). focus: zoom out after this long, and wait for it. attention: how long the pointer circles (default 1200).",
                    },
                    "rect": {
                        "type": "object",
                        "description": "focus: a fixed area of the viewport, {x, y, width, height} in CSS px.",
                    },
                    "selector": {
                        "type": "string",
                        "description": "focus, attention: a CSS selector of an element in the top document.",
                    },
                    "pointer": { "type": "boolean", "description": "focus: follow the pointer." },
                    "zoom": { "type": "number", "description": "focus: the zoom factor, above 1 and at most 4." },
                    "x": { "type": "number", "description": "attention: where, in CSS px." },
                    "y": { "type": "number", "description": "attention: where, in CSS px." },
                    "radius": { "type": "number", "description": "attention: the circle's radius in px (default 40)." },
                    "loops": { "type": "integer", "description": "attention: how many times the pointer circles (default 2)." },
                    "name": { "type": "string", "description": "mark: the mark's name; setting it again moves it." },
                    "speed": { "type": "number", "description": "speed: how many times faster, 1 to 32; 1 ends a speed-up begun without `from`." },
                    "from": { "type": "string", "description": "speed, discard: the mark the stretch begins at." },
                    "to": { "type": "string", "description": "speed, discard: the mark the stretch ends at; now when left out." },
                },
                "required": ["action"],
            }),
        }
    }
}

#[async_trait]
impl Tool for RecordingTool {
    fn spec(&self) -> ToolSpec {
        Self::described()
    }

    async fn call(&self, ctx: ToolContext, args: Value) -> anyhow::Result<ToolOutput> {
        /// What the actions take, but for how a recording is edited and what its
        /// annotations are given.
        #[derive(Deserialize)]
        struct Asked {
            #[serde(default)]
            action: String,
            id: Option<String>,
            #[serde(default)]
            follow: bool,
        }
        let asked: Asked = serde_json::from_value(args.clone()).context("invalid arguments")?;
        let id = asked.id.as_deref();
        let named = || id.context("pass the recording's `id`");
        // How the edit is made, of what was passed of it.
        let options = || {
            let mut options = serde_json::Map::new();
            for key in [
                "capture",
                "idle",
                "idle_by",
                "ripple",
                "burst",
                "motion_threshold",
                "fps",
                "cuts",
            ] {
                if let Some(value) = args.get(key).filter(|value| !value.is_null()) {
                    options.insert(key.to_owned(), value.clone());
                }
            }
            serde_json::from_value(options.into())
                .context("invalid capture, idle, idle_by, ripple, burst, motion_threshold or fps")
        };
        match asked.action.as_str() {
            "start" => {
                let target = match args.get("tab").filter(|tab| !tab.is_null()) {
                    Some(tab) => {
                        let tab = ctx.browser.resolve_tab(tab)?;
                        let tabs = ctx.browser.tabs().await?;
                        let named = tabs.into_iter().find(|listed| listed.tab == tab);
                        Some(named.and_then(|tab| tab.chosen).context("no such tab")?)
                    }
                    None => None,
                };
                shown(&self.0.start(target.as_deref(), asked.follow).await?)
            }
            kind @ ("focus" | "attention") => {
                let moves_pointer = kind == "attention" || args["selector"].is_string();
                let annotation = serde_json::from_value(args).context("invalid arguments")?;
                let pointer = if moves_pointer {
                    let target = self.0.annotated(id)?;
                    let tab = ctx.browser.resolve_tab(&json!(target))?;
                    let page = browse_page::state::tab(&ctx, tab).await?.page(&ctx).await?;
                    ctx.check_input(tab, kind, false).await?;
                    Some(TabPointer {
                        session: super::session_for(&ctx, &page).await?,
                        page,
                        human: ctx.browser.human_input(tab).await,
                    })
                } else {
                    None
                };
                let pointer = pointer.as_ref().map(|pointer| pointer as &dyn Pointer);
                let done = self.0.annotate(kind, annotation, pointer);
                Ok(ToolOutput::text(done.await?))
            }
            kind @ ("caption" | "reset_focus" | "mark" | "speed" | "discard") => {
                let annotation = serde_json::from_value(args).context("invalid arguments")?;
                Ok(ToolOutput::text(
                    self.0.annotate(kind, annotation, None).await?,
                ))
            }
            "retarget" => {
                let tab = args.get("tab").context("pass the `tab` to go on with")?;
                let tab = ctx.browser.resolve_tab(tab)?;
                shown(&self.0.retarget(named()?, &tab.to_string()).await?)
            }
            "stop" => shown(&self.0.stop(named()?, options()?).await?),
            "edit" => shown(&self.0.edit(named()?, options()?)?),
            "status" => shown(&self.0.get(named()?)?),
            "list" => shown(&self.0.list()),
            other => bail!("unknown action {other:?}"),
        }
    }
}

/// A tab's pointer as the page tools move it, which knows where it was left.
struct TabPointer {
    session: Arc<TabSession>,
    page: Arc<TabPage>,
    /// Whether it travels along a way the eye can follow.
    human: bool,
}

#[async_trait]
impl Pointer for TabPointer {
    async fn travel(&self, x: f64, y: f64) -> anyhow::Result<()> {
        let mut input = Input::new(&self.page, self.human).await;
        input.move_to(Point { x, y }, 1).await?;
        Ok(())
    }

    /// Is at `x`,`y` at once, unpaced, for a path drawn a frame at a time; the page tools
    /// go on from there.
    async fn step(&self, x: f64, y: f64) -> anyhow::Result<()> {
        let mut input = Input::new(&self.page, false).await;
        self.session.point_at(x, y).await?;
        input.set_pointer(Point { x, y });
        Ok(())
    }
}

/// How the session's automation moves the pointer and types.
pub(super) struct PaceTool(pub Paced);

impl PaceTool {
    pub(super) fn described() -> ToolSpec {
        ToolSpec {
            name: "pace".into(),
            description: "How your pointer moves in a tab: `instant` (it \
                jumps to each action), `fast` (the default: quick travel the eye can follow, \
                and text typed out) or `slow` (unhurried, for demos). It is the session's: \
                the same for every caller, kept until it is set again, also over a suspend. \
                Pass `pace` to set it; without it the tool tells what it is."
                .into(),
            output_schema: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "pace": { "type": "string", "enum": ["instant", "fast", "slow"] },
                },
            }),
        }
    }
}

#[async_trait]
impl Tool for PaceTool {
    fn spec(&self) -> ToolSpec {
        Self::described()
    }

    async fn call(&self, _ctx: ToolContext, args: Value) -> anyhow::Result<ToolOutput> {
        #[derive(Deserialize)]
        struct Asked {
            pace: Option<Pace>,
        }
        let asked: Asked =
            serde_json::from_value(args).context("pass a `pace` of instant, fast or slow")?;
        if let Some(pace) = asked.pace {
            self.0.set(pace);
        }
        shown(&json!({ "pace": self.0.get() }))
    }
}

/// A value as a tool shows it: JSON.
fn shown(value: &impl serde::Serialize) -> anyhow::Result<ToolOutput> {
    Ok(ToolOutput::text(serde_json::to_string_pretty(value)?))
}
