//! What the session does around `browse`'s page tools where they fall short of what a
//! person sees and does: text and menus in frames, elements under what stays on top of a
//! page, and long texts typed at a person's pace.

use std::{collections::HashMap, sync::Arc, time::Duration};

use anyhow::{Context, bail};
use async_trait::async_trait;
use browse_core::{Tool, ToolContext, ToolOutput, ToolSpec};
use browse_page::{
    Element, TabPage,
    page::v,
    state::{Baseline, PageTab, RefTarget},
    target::Spec,
};
use serde_json::{Map, Value, json};
use tokio::time::{Instant, sleep, timeout};
use tracing::warn;

use super::tab::TYPE_KEYS;

/// How long `wait_for` waits when it is not told.
const WAITS_FOR: Duration = Duration::from_secs(10);
/// How long a frame gets to say whether it has a text before what it has counts as not
/// known.
const FRAME_ANSWERS_WITHIN: Duration = Duration::from_secs(1);
const LOOK_AGAIN_EVERY: Duration = Duration::from_millis(150);
/// How long an element that is brought to the middle of its page gets to stop moving.
const SCROLL_SETTLES_WITHIN: Duration = Duration::from_millis(1500);

/// `browse`'s `wait_for`, with `text` and `textGone` looked for in every frame of the tab,
/// as a person reads the page: `browse` reads only the top document's. The text is
/// waited for first, and then whatever else the call waits for, which is `browse`'s.
pub(super) struct WaitFor(pub Arc<dyn Tool>);

#[async_trait]
impl Tool for WaitFor {
    fn spec(&self) -> ToolSpec {
        let mut spec = self.0.spec();
        spec.description.push_str(WAIT_IN_STEPS);
        spec
    }

    async fn call(&self, ctx: ToolContext, args: Value) -> anyhow::Result<ToolOutput> {
        // A browser that stops answering holds the call no longer than its own waits.
        let limit = waits(&args)
            + Duration::from_millis(args["ms"].as_u64().unwrap_or(0))
            + Duration::from_secs(10);
        let output = match timeout(limit, wait_for(self.0.as_ref(), ctx, args)).await {
            Ok(Ok(output)) => output,
            // As `browse` tells what went wrong: in the tool's result.
            Ok(Err(err)) => ToolOutput::error(format!("{err:#}")),
            Err(_) => ToolOutput::error(format!(
                "wait_for did not finish within {} s: the browser stopped answering",
                limit.as_secs()
            )),
        };
        match text_of_any(&output) {
            Some(said) if output.is_error && said.starts_with("Timed out") => {
                Ok(ToolOutput::error(format!("{said}. {CALL_AGAIN}")))
            }
            _ => Ok(output),
        }
    }
}

/// A call's answer comes when the call ends, and a proxy on the way may give up on one
/// that is silent for a minute, while the wait goes on: waits that are longer go in calls
/// that are shorter.
const WAIT_IN_STEPS: &str = " Each call waits 50 s at most (timeout 50000) where a proxy may stand between you and the session, as one may end a call that is silent for a minute: to wait longer, call again.";
const CALL_AGAIN: &str =
    "Call wait_for again to keep waiting, with a timeout of 50000 or less per call";

/// The first text of a tool's output, error or not.
fn text_of_any(output: &ToolOutput) -> Option<String> {
    match output.content.first() {
        Some(browse_core::Content::Text { text }) => Some(text.clone()),
        _ => None,
    }
}

/// `browse`'s `scroll`, which brings an element it names clear of what covers it as well.
pub(super) struct Scroll(pub Arc<dyn Tool>);

#[async_trait]
impl Tool for Scroll {
    fn spec(&self) -> ToolSpec {
        self.0.spec()
    }

    async fn call(&self, ctx: ToolContext, args: Value) -> anyhow::Result<ToolOutput> {
        let scrolled = self.0.call(ctx.clone(), args.clone()).await?;
        if scrolled.is_error || !scrolls_to_element(&args) {
            return Ok(scrolled);
        }
        let smooth = match args["tab"].as_i64() {
            Some(tab) => ctx.browser.human_input(tab).await,
            None => false,
        };
        match clear_of_overlays(&ctx, &args, smooth).await {
            // Where the page is now is told by a scroll that finds the element there.
            Ok(true) => self.0.call(ctx, args).await,
            Ok(false) => Ok(scrolled),
            Err(err) => {
                warn!("a scroll leaves its element where it may be covered: {err:#}");
                Ok(scrolled)
            }
        }
    }
}

/// `browse`'s `type`, with its text typed out at the session's pace, and its `submit`
/// told of. `browse` waits for the page to take in each key
/// before the next and spaces them as a slow typist does, a fifth of a second a key or
/// more, and bounds the whole call by its `timeout` whatever the text: a long text took
/// longer than a person would, and could be cut off. Typed out here, it takes what the
/// pace plans for it, a long text in quick bursts, and the call is bounded by nothing but
/// that.
pub(super) struct Type {
    pub typed: Arc<dyn Tool>,
    /// `browse`'s `press`, which presses Enter as the session's pace has keys pressed.
    pub press: Arc<dyn Tool>,
}

/// Moves the pointer to a field before a tool acts on it.
pub(super) struct PointToField {
    pub tool: Arc<dyn Tool>,
    pub hover: Arc<dyn Tool>,
}

#[async_trait]
impl Tool for PointToField {
    fn spec(&self) -> ToolSpec {
        self.tool.spec()
    }

    async fn call(&self, ctx: ToolContext, mut args: Value) -> anyhow::Result<ToolOutput> {
        let fields = args
            .get_mut("fields")
            .and_then(Value::as_array_mut)
            .filter(|_| self.tool.spec().name == "fill");
        let Some(fields) = fields else {
            self.point(&ctx, &args).await;
            return self.tool.call(ctx, args).await;
        };
        // Let browse report invalid batches before any field is changed.
        if fields.is_empty() || fields.iter().any(|field| !valid_fill_field(field)) {
            return self.tool.call(ctx, args).await;
        }

        let fields = std::mem::take(fields);
        let mut common = args.as_object().expect("fill has arguments").clone();
        for key in ["fields", "ref", "selector", "value", "checked"] {
            common.remove(key);
        }
        let mut filled = Vec::new();
        let mut report = Map::new();
        let last = fields.len() - 1;
        for (index, field) in fields.into_iter().enumerate() {
            let mut given = common.clone();
            for key in ["ref", "selector", "value", "checked"] {
                if let Some(value) = field.get(key) {
                    given.insert(key.to_owned(), value.clone());
                }
            }
            if index != last {
                given.remove("submit");
            }
            let one = Value::Object(given);
            self.point(&ctx, &one).await;
            let output = match self.tool.call(ctx.clone(), one).await {
                Ok(output) if !output.is_error => output,
                result => {
                    let reason = match result {
                        Ok(output) => text_of_any(&output).unwrap_or_default(),
                        Err(error) => format!("{error:#}"),
                    };
                    let spec = Spec::from_args(&field).expect("a validated field");
                    let done = filled
                        .iter()
                        .filter_map(|field: &Value| field["target"].as_str());
                    let before = if filled.is_empty() {
                        "No field was filled".to_owned()
                    } else {
                        format!("Filled {}", done.collect::<Vec<_>>().join(", "))
                    };
                    bail!("{before}; then {} failed: {reason}", spec.label());
                }
            };
            let said = text_of(&output).context("fill returned no text")?;
            let mut part: Map<String, Value> = serde_json::from_str(&said)?;
            let current = part.remove("filled");
            report.extend(part);
            match current {
                Some(Value::Array(current)) => filled.extend(current),
                // A dialog interrupted the action.
                _ => break,
            }
            if report.contains_key("dialog") {
                break;
            }
        }
        if !filled.is_empty() {
            report.insert("filled".into(), Value::Array(filled));
        }
        Ok(ToolOutput::text(serde_json::to_string_pretty(&report)?))
    }
}

impl PointToField {
    async fn point(&self, ctx: &ToolContext, args: &Value) {
        if Spec::from_args(args).is_none() {
            return;
        }
        let hover = json!({
            "tab": args["tab"],
            "ref": args["ref"],
            "selector": args["selector"],
            "position": args["position"],
            "force": args["force"],
            "timeout": args["timeout"],
        });
        // Fill and selection can still work where the field cannot be reached by hover.
        let _ = self.hover.call(ctx.clone(), hover).await;
    }
}

fn valid_fill_field(field: &Value) -> bool {
    let value = &field["value"];
    Spec::from_args(field).is_some()
        && (value.is_null() || value.is_string() || value.is_number() || value.is_boolean())
        && (value.is_null() == field["checked"].is_boolean())
}

/// What a key typed out at a person's pace takes at most with a `delay` of its own,
/// waits for the page included.
const TYPING_A_KEY_TAKES: Duration = Duration::from_millis(250);
/// How long the page gets to take in typed text before Enter submits it, and to answer
/// the Enter.
const TYPED_SETTLES: Duration = Duration::from_millis(120);
const SUBMIT_ANSWERED_WITHIN: Duration = Duration::from_millis(400);
/// What the focused field holds, through the frames and shadow roots it is in: null where
/// it is no field or in a frame of another origin.
const FOCUSED_TEXT: &str = "(() => {
    let focused = document.activeElement;
    while (focused) {
        const inner = focused.shadowRoot?.activeElement ?? focused.contentDocument?.activeElement;
        if (!inner) break;
        focused = inner;
    }
    if (!focused) return null;
    if (typeof focused.value === 'string') return focused.value;
    return focused.isContentEditable ? focused.innerText : null;
})()";

#[async_trait]
impl Tool for Type {
    fn spec(&self) -> ToolSpec {
        self.typed.spec()
    }

    async fn call(&self, ctx: ToolContext, mut args: Value) -> anyhow::Result<ToolOutput> {
        let Some(tab) = args["tab"].as_i64() else {
            return self.typed.call(ctx, args).await;
        };
        let Some(text) = args["text"].as_str().map(str::to_owned) else {
            return self.typed.call(ctx, args).await;
        };
        let typed_out = ctx.browser.human_input(tab).await;
        let delay = args["delay"].as_f64().unwrap_or(0.0).clamp(0.0, 2_000.0);
        let submit = args["submit"].as_bool().unwrap_or(false);
        let ours = typed_out && delay == 0.0;
        if !ours && !submit {
            // A `delay` of the caller's own is `browse`'s to keep, and is given its time.
            let takes = (TYPING_A_KEY_TAKES + Duration::from_secs_f64(delay / 1000.0))
                .saturating_mul(text.chars().count() as u32);
            let asked = args["timeout"]
                .as_u64()
                .map_or(WAITS_FOR, Duration::from_millis);
            if typed_out && takes > asked && args.is_object() {
                args["timeout"] = json!(takes.min(Duration::from_secs(300)).as_millis() as u64);
            }
            return self.typed.call(ctx, args).await;
        }
        args["submit"] = json!(false);
        if ours {
            // `browse` clicks into the field, as a person would before typing.
            args["text"] = json!("");
        }
        let output = self.typed.call(ctx.clone(), args).await?;
        let Some(said) = text_of(&output) else {
            return Ok(output);
        };
        let mut out: Map<String, Value> = serde_json::from_str(&said).unwrap_or_default();
        let page = ctx.browser.cdp(tab).await?;
        if ours {
            page.send(TYPE_KEYS, json!({ "text": text }), None)
                .await
                .map_err(|err| anyhow::anyhow!("typing failed: {err}"))?;
            out.insert("typed".into(), json!(text.chars().count()));
        }
        if submit {
            let held = focused_text(page.as_ref()).await;
            // An editor takes typed text in once it hears of it, which may be after the
            // keys: an Enter before then submits what it had.
            sleep(TYPED_SETTLES).await;
            let pressed = json!({ "tab": tab, "key": "Enter" });
            let pressed = self.press.call(ctx.clone(), pressed).await?;
            if pressed.is_error {
                return Ok(pressed);
            }
            if let Some(said) = text_of(&pressed) {
                let more: Map<String, Value> = serde_json::from_str(&said).unwrap_or_default();
                for (key, value) in more {
                    out.entry(key).or_insert(value);
                }
            }
            out.insert("submitted".into(), json!(true));
            sleep(SUBMIT_ANSWERED_WITHIN).await;
            if let Some(held) = held.filter(|held| !held.trim().is_empty()) {
                let after = focused_text(page.as_ref()).await;
                let cleared = after.as_deref().is_none_or(|after| after != held);
                out.insert("fieldChanged".into(), json!(cleared));
                if !cleared {
                    out.insert(
                        "note".into(),
                        json!("the field still holds its text after Enter: the page may send it with a button instead"),
                    );
                }
            }
        }
        Ok(ToolOutput::text(serde_json::to_string_pretty(&out)?))
    }
}

/// What the focused field holds, where that can be told.
async fn focused_text(page: &dyn browse_core::Cdp) -> Option<String> {
    let asked = json!({ "expression": FOCUSED_TEXT, "returnByValue": true });
    let answer = timeout(
        FRAME_ANSWERS_WITHIN,
        page.send("Runtime.evaluate", asked, None),
    )
    .await
    .ok()?
    .ok()?;
    answer["result"]["value"].as_str().map(str::to_owned)
}

/// `browse`'s `snapshot`, which shows what is open in a frame whatever the page around
/// it takes of the snapshot's items. `browse` gives the top document the items first and a
/// frame what is left, in document order: a page with many controls leaves a frame none,
/// or cuts what it shows of it where a menu or listbox just opened at the end of its body;
/// and `find`, which counts the page's navigation as well, then finds nothing in it.
pub(super) struct Snapshot(pub Arc<dyn Tool>);

#[async_trait]
impl Tool for Snapshot {
    fn spec(&self) -> ToolSpec {
        self.0.spec()
    }

    async fn call(&self, ctx: ToolContext, mut args: Value) -> anyhow::Result<ToolOutput> {
        let as_is = ["within", "diff", "delta"]
            .iter()
            .any(|key| !args[*key].is_null() && args[*key] != json!(false))
            || args["mode"] == "aria"
            || args["frames"] == json!(false);
        if as_is || !args.is_object() {
            return self.0.call(ctx, args).await;
        }
        let find = !args["find"].is_null();
        // What `find` shows is only what matches: it may as well look through all it can.
        if find && args["maxItems"].is_null() {
            args["maxItems"] = json!(MOST_ITEMS);
        }
        let output = self.0.call(ctx.clone(), args.clone()).await?;
        let Some(said) = text_of(&output) else {
            return Ok(output);
        };
        let looks_in_frames = if find {
            said.starts_with("No snapshot lines matched")
        } else {
            said.contains("maxItems reached")
        };
        if !looks_in_frames {
            return Ok(output);
        }
        let mut refs = Refs::kept(&ctx, &args).await?;
        let more = if find {
            found_in_frames(self.0.as_ref(), &ctx, &args, &mut refs).await
        } else {
            open_in_frames(self.0.as_ref(), &ctx, &args, &mut refs).await
        };
        refs.settle(&ctx).await;
        match more {
            Ok(Some(more)) if find => Ok(ToolOutput::text(more)),
            Ok(Some(more)) => Ok(ToolOutput::text(format!("{said}\n{more}"))),
            Ok(None) => Ok(output),
            Err(err) => {
                warn!("a snapshot leaves out what its frames show: {err:#}");
                Ok(output)
            }
        }
    }
}

/// The refs of a snapshot, kept while snapshots of parts of the page are taken for it:
/// `browse` gives each snapshot refs of its own and forgets those of the one before, and
/// every ref the call shows has to resolve.
struct Refs {
    tab: Arc<PageTab>,
    selectors: HashMap<String, RefTarget>,
    latest: Option<Baseline>,
    baseline: Option<Baseline>,
}

impl Refs {
    /// The refs of the snapshot the tab took last.
    async fn kept(ctx: &ToolContext, args: &Value) -> anyhow::Result<Self> {
        let tab = browse_page::state::tab(ctx, browse_core::require_tab(args)?).await?;
        let (selectors, latest, baseline) = {
            let refs = tab.refs.lock().expect("not poisoned");
            (
                refs.selectors.clone(),
                refs.latest.clone(),
                refs.baseline.clone(),
            )
        };
        Ok(Self {
            tab,
            selectors,
            latest,
            baseline,
        })
    }

    /// Takes in the refs of the snapshot just taken, and has the next one name what the
    /// first named as the first did: refs are given again to the elements of the latest
    /// snapshot, and a diff is against the last whole one.
    fn take_in(&mut self) {
        let mut refs = self.tab.refs.lock().expect("not poisoned");
        for (id, target) in refs.selectors.drain() {
            self.selectors.entry(id).or_insert(target);
        }
        refs.latest = self.latest.clone();
        refs.baseline = self.baseline.clone();
    }

    /// Leaves every ref taken in resolvable, and each frame knowing the elements they
    /// were given to, as `browse` has a frame know those of its last snapshot.
    async fn settle(self, ctx: &ToolContext) {
        self.tab.refs.lock().expect("not poisoned").selectors = self.selectors.clone();
        let Ok(page) = self.tab.page(ctx).await else {
            return;
        };
        let main = page.main_frame();
        let mut by_frame: HashMap<String, Vec<Value>> = HashMap::new();
        for (id, target) in &self.selectors {
            let frame = target.frame.as_ref().map_or(&main, |(frame, _)| frame);
            let role = browse_page::target::aria_role(&target.role).then_some(&target.role);
            let name = role.and(target.name.as_ref());
            let remembered =
                json!({ "id": id, "role": role, "name": name, "selector": target.selector });
            by_frame.entry(frame.clone()).or_default().push(remembered);
        }
        for (frame, list) in by_frame {
            let injected = list.iter().any(|remembered| {
                remembered["selector"]
                    .as_str()
                    .is_some_and(|s| s.contains(" >> "))
            });
            let remember = page.call_value(&frame, "rememberRefs", vec![v(list)], injected);
            let _ = timeout(Duration::from_secs(2), remember).await;
        }
    }
}

/// The most items a snapshot shows.
const MOST_ITEMS: u64 = 200;
/// What is open on top of a document, as menus and listboxes are once they are opened.
const OPEN_ON_TOP: &str =
    "[role='listbox'], [role='menu'], dialog[open], [role='dialog'], [role='alertdialog']";
/// A function of an element that says the way to it from its document's root, as a CSS
/// selector; null for one in a shadow root, which no such selector reaches.
const PATH_TO: &str = "function () {
    const steps = [];
    let element = this;
    while (element !== document.documentElement) {
        const parent = element.parentElement;
        if (!parent) return null;
        steps.unshift(`${CSS.escape(element.localName)}:nth-child(${Array.prototype.indexOf.call(parent.children, element) + 1})`);
        element = parent;
    }
    return [':root', ...steps].join(' > ');
}";
const INTO_FRAME: &str = " >> internal:control=enter-frame >> ";

/// The first text of a tool's output that is no error.
fn text_of(output: &ToolOutput) -> Option<String> {
    match output.content.first() {
        Some(browse_core::Content::Text { text }) if !output.is_error => Some(text.clone()),
        _ => None,
    }
}

/// A frame of the tab other than its top document.
struct Frame {
    id: String,
    url: String,
    /// A selector that reaches into it from the top document.
    into: String,
}

/// The tab's page, and its frames other than its top document.
async fn frames(ctx: &ToolContext, args: &Value) -> anyhow::Result<(Arc<TabPage>, Vec<Frame>)> {
    let tab = browse_core::require_tab(args)?;
    let page = browse_page::state::tab(ctx, tab).await?.page(ctx).await?;
    let main = page.main_frame();
    let mut found = Vec::new();
    for frame in page.frames() {
        if frame.id == main {
            continue;
        }
        let into = timeout(FRAME_ANSWERS_WITHIN * 2, into_frame(&page, &frame.id)).await;
        if let Ok(Some(into)) = into {
            found.push(Frame {
                id: frame.id,
                url: frame.url,
                into,
            });
        }
    }
    Ok((page, found))
}

/// A selector that reaches from the top document into `frame`, to go before what is
/// looked for in it.
async fn into_frame(page: &Arc<TabPage>, frame: &str) -> Option<String> {
    let main = page.main_frame();
    let mut steps = Vec::new();
    let mut frame = frame.to_owned();
    while frame != main && steps.len() < 16 {
        let owner = page.frame_owner(&frame).await.ok()?;
        steps.push(path_to(page, &owner).await?);
        frame = owner.frame.clone();
    }
    steps.reverse();
    Some(format!("{}{INTO_FRAME}", steps.join(INTO_FRAME)))
}

async fn path_to(page: &Arc<TabPage>, element: &Element) -> Option<String> {
    let asked = json!({
        "objectId": element.object_id,
        "functionDeclaration": PATH_TO,
        "returnByValue": true,
    });
    let path = page
        .send("Runtime.callFunctionOn", asked, element.session.as_deref())
        .await
        .ok()?;
    path["result"]["value"].as_str().map(str::to_owned)
}

/// What `find` matches in each frame, looked for there alone; none where nothing matches.
async fn found_in_frames(
    tool: &dyn Tool,
    ctx: &ToolContext,
    args: &Value,
    refs: &mut Refs,
) -> anyhow::Result<Option<String>> {
    let mut found = Vec::new();
    let (_, frames) = frames(ctx, args).await?;
    for Frame { url, into, .. } in frames {
        let mut within = args.clone();
        within["within"] = json!(format!("{into}:root > body"));
        let output = tool.call(ctx.clone(), within).await?;
        refs.take_in();
        let Some(said) = text_of(&output) else {
            continue;
        };
        if !said.starts_with("No snapshot lines matched") {
            found.push(format!("In the frame of {url}:\n{said}"));
        }
    }
    Ok((!found.is_empty()).then(|| found.join("\n")))
}

/// What is open on top of each frame's document, as snapshots of it alone; none where
/// nothing is.
async fn open_in_frames(
    tool: &dyn Tool,
    ctx: &ToolContext,
    args: &Value,
    refs: &mut Refs,
) -> anyhow::Result<Option<String>> {
    let mut shown = Vec::new();
    let (page, frames) = frames(ctx, args).await?;
    for Frame { id, url, into } in frames {
        let Ok(document) = page.document(&id).await else {
            continue;
        };
        let asked = json!({
            "objectId": document.object_id,
            "functionDeclaration": format!(
                "function (selector) {{ const pathTo = {PATH_TO}; return Array.from(this.querySelectorAll(selector)).filter((open) => open.checkVisibility()).map((open) => pathTo.call(open)).filter(Boolean); }}"
            ),
            "arguments": [{ "value": OPEN_ON_TOP }],
            "returnByValue": true,
        });
        let Ok(open) = page
            .send("Runtime.callFunctionOn", asked, document.session.as_deref())
            .await
        else {
            continue;
        };
        let paths = open["result"]["value"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        for path in paths.iter().filter_map(Value::as_str) {
            let mut within = args.clone();
            within["within"] = json!(format!("{into}{path}"));
            let output = tool.call(ctx.clone(), within).await?;
            refs.take_in();
            if let Some(said) = text_of(&output) {
                shown.push(format!("- open in the frame of {url}:\n{said}"));
            }
        }
    }
    Ok((!shown.is_empty()).then(|| shown.join("\n")))
}

async fn wait_for(
    tool: &dyn Tool,
    ctx: ToolContext,
    mut args: Value,
) -> anyhow::Result<ToolOutput> {
    let text = args.get("text").and_then(Value::as_str).map(str::to_owned);
    let gone = args
        .get("textGone")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if text.is_none() && gone.is_none() {
        return tool.call(ctx, args).await;
    }
    let tab = browse_core::require_tab(&args)?;
    let exact = args["exact"].as_bool().unwrap_or(false);
    let waits = waits(&args);
    if let Some(ms) = args["ms"].as_u64() {
        sleep(Duration::from_millis(ms.min(120_000))).await;
    }
    let started = Instant::now();
    let deadline = started + waits;
    let page = browse_page::state::tab(&ctx, tab).await?.page(&ctx).await?;
    let mut waited = Vec::new();
    if let Some(text) = &text {
        waited.push(format!("text {text:?}"));
    }
    if let Some(gone) = &gone {
        waited.push(format!("text {gone:?} to disappear"));
    }
    // The other conditions are `browse`'s, asked of it at each look with no time to wait
    // beyond it, so that all of them hold at once.
    let object = args.as_object_mut().context("invalid arguments")?;
    for found in ["text", "textGone", "exact", "ms"] {
        object.remove(found);
    }
    let more = ["url", "urlRegex", "ref", "selector", "load"]
        .iter()
        .any(|key| object.get(*key).is_some_and(|value| !value.is_null()));
    let texts_hold = || async {
        let shown = match &text {
            Some(text) => shows(&page, text, exact).await == Some(true),
            None => true,
        };
        shown
            && match &gone {
                Some(gone) => shows(&page, gone, exact).await == Some(false),
                None => true,
            }
    };
    let mut why: Option<String>;
    let mut out = loop {
        page.ensure_no_dialog()?;
        if texts_hold().await {
            if !more {
                let mut out = Map::new();
                out.insert("ok".into(), json!(true));
                out.insert("url".into(), json!(page.main_url()));
                break out;
            }
            let look = LOOK_AGAIN_EVERY.min(deadline.saturating_duration_since(Instant::now()));
            args["timeout"] = json!(look.as_millis() as u64);
            let rest = tool.call(ctx.clone(), args.clone()).await?;
            match text_of(&rest) {
                // What `browse` waited on held then: the text still holds as well.
                Some(said) if texts_hold().await => {
                    let out: Map<String, Value> = serde_json::from_str(&said).unwrap_or_default();
                    if let Some(rest) = out.get("waitedFor").and_then(Value::as_str) {
                        waited.push(rest.to_owned());
                    }
                    break out;
                }
                // The text changed meanwhile.
                Some(_) => {
                    why = None;
                    sleep(LOOK_AGAIN_EVERY.min(deadline.saturating_duration_since(Instant::now())))
                        .await;
                }
                None => {
                    let said = match rest.content.first() {
                        Some(browse_core::Content::Text { text }) => text.clone(),
                        _ => String::new(),
                    };
                    if !said.starts_with("Timed out") {
                        return Ok(rest);
                    }
                    why = Some(said);
                }
            }
        } else {
            why = None;
            sleep(LOOK_AGAIN_EVERY.min(deadline.saturating_duration_since(Instant::now()))).await;
        }
        if Instant::now() >= deadline {
            page.release().await;
            match why {
                Some(why) => bail!(
                    "Timed out after {} ms: {} held in the page or one of its frames, but not the rest ({why})",
                    waits.as_millis(),
                    waited.join(", ")
                ),
                None => bail!(
                    "Timed out after {} ms waiting for {} in the page or any of its frames",
                    waits.as_millis(),
                    waited.join(", ")
                ),
            }
        }
    };
    page.release().await;
    out.insert("waitedFor".into(), json!(waited.join(", ")));
    out.insert(
        "waitedMs".into(),
        json!(started.elapsed().as_millis() as u64),
    );
    Ok(ToolOutput::text(serde_json::to_string_pretty(&out)?))
}

/// How long a `wait_for` waits for its conditions.
fn waits(args: &Value) -> Duration {
    args["timeout"]
        .as_u64()
        .map_or(WAITS_FOR, Duration::from_millis)
        .min(Duration::from_secs(300))
}

/// A function of a document that says whether it shows `text`, as a person reads it: in
/// text that is drawn, of an element that is visible, with a size, and within the page
/// rather than put off it, as text for screen readers is. `innerText` alone counts what
/// is off the page, and all of a document that is not drawn, as one in a hidden frame.
const SHOWS_TEXT: &str = "function (text, exact) {
    const doc = this, view = doc.defaultView, body = doc.body;
    if (!body || !view) return false;
    const width = Math.max(doc.documentElement.scrollWidth, view.innerWidth);
    const height = Math.max(doc.documentElement.scrollHeight, view.innerHeight);
    const visible = new Map();
    const isVisible = (element) => {
        let known = visible.get(element);
        if (known === undefined) {
            known = element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
            visible.set(element, known);
        }
        return known;
    };
    const blocks = new Map();
    const blockOf = (element) => {
        let block = blocks.get(element);
        if (block === undefined) {
            block = element;
            while (block.parentElement && view.getComputedStyle(block).display.startsWith('inline')) block = block.parentElement;
            blocks.set(element, block);
        }
        return block;
    };
    const range = doc.createRange();
    const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let content = '';
    let lastBlock = null;
    for (let node = walker.nextNode(), seen = 0; node && seen < 50000; node = walker.nextNode(), seen++) {
        const parent = node.parentElement;
        if (!parent || !node.data.trim() || !isVisible(parent)) continue;
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width <= 1 && rect.height <= 1) continue;
        const x = rect.left + view.scrollX, y = rect.top + view.scrollY;
        if (x + rect.width <= 0 || y + rect.height <= 0 || x >= width || y >= height) continue;
        const block = blockOf(parent);
        content += (block === lastBlock ? '' : ' ') + node.data;
        lastBlock = block;
    }
    if (exact) return content.includes(text);
    const normalize = (value) => value.replace(/\\s+/g, ' ').trim().toLowerCase();
    return normalize(content).includes(normalize(text));
}";
/// A function of a frame's element that says whether what it shows can be seen at all.
const FRAME_SHOWN: &str = "function () {
    if (!this.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const rect = this.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    const doc = this.ownerDocument, view = doc.defaultView;
    const x = rect.left + view.scrollX, y = rect.top + view.scrollY;
    const width = Math.max(doc.documentElement.scrollWidth, view.innerWidth);
    const height = Math.max(doc.documentElement.scrollHeight, view.innerHeight);
    return x + rect.width > 0 && y + rect.height > 0 && x < width && y < height;
}";

/// Whether the top document or any frame in it that can be seen, of whatever origin,
/// shows `text`: true once one does, false once each said it does not, and not known
/// while one that is still there did not say, as a busy one or one whose document is
/// being replaced.
async fn shows(page: &Arc<TabPage>, text: &str, exact: bool) -> Option<bool> {
    let mut known = true;
    for frame in page.frames() {
        let asked = async {
            if !frame_shown(page, &frame.id).await? {
                return anyhow::Ok(Value::Bool(false));
            }
            let document = page.document(&frame.id).await?;
            let asked = json!({
                "objectId": document.object_id,
                "functionDeclaration": SHOWS_TEXT,
                "arguments": [{ "value": text }, { "value": exact }],
                "returnByValue": true,
            });
            let found = page
                .send("Runtime.callFunctionOn", asked, document.session.as_deref())
                .await?;
            Ok(found["result"]["value"].clone())
        };
        match timeout(FRAME_ANSWERS_WITHIN, asked).await {
            Ok(Ok(found)) if found.as_bool() == Some(true) => return Some(true),
            Ok(Ok(found)) if found.as_bool() == Some(false) => {}
            // A frame that is gone shows nothing.
            _ if page.frame(&frame.id).is_none() => {}
            _ => known = false,
        }
    }
    known.then_some(false)
}

/// Whether a frame, and each frame around it, is drawn where it can be seen.
async fn frame_shown(page: &Arc<TabPage>, frame: &str) -> anyhow::Result<bool> {
    let main = page.main_frame();
    let mut frame = frame.to_owned();
    for _ in 0..16 {
        if frame == main {
            return Ok(true);
        }
        let owner = page.frame_owner(&frame).await?;
        let asked = json!({
            "objectId": owner.object_id,
            "functionDeclaration": FRAME_SHOWN,
            "returnByValue": true,
        });
        let shown = page
            .send("Runtime.callFunctionOn", asked, owner.session.as_deref())
            .await?;
        if shown["result"]["value"].as_bool() != Some(true) {
            return Ok(false);
        }
        frame = owner.frame;
    }
    Ok(false)
}

/// Whether a `scroll` call brings an element into view: it names one and no distance or
/// edge.
fn scrolls_to_element(args: &Value) -> bool {
    let named = ["ref", "selector"].iter().any(|key| {
        args[*key]
            .as_str()
            .is_some_and(|named| !named.trim().is_empty())
    });
    let by = ["deltaX", "deltaY"]
        .iter()
        .any(|key| args[*key].as_f64().is_some_and(|delta| delta != 0.0));
    named && !by && args["to"].is_null()
}

/// Brings the element a `scroll` brought into view to the middle of what scrolls it, when
/// something that stays put as the page scrolls, as a sticky or fixed header does, covers
/// it there: `browse` scrolls no further than to where the element is in the viewport, and
/// an input to it would then reach what covers it. True when it moved it.
async fn clear_of_overlays(ctx: &ToolContext, args: &Value, smooth: bool) -> anyhow::Result<bool> {
    let tab = browse_core::require_tab(args)?;
    let (page, element, _) = browse_page::resolve_element(
        ctx,
        tab,
        args["ref"].as_str(),
        args["selector"].as_str(),
        Duration::from_secs(2),
    )
    .await?;
    if !covered(&page, &element).await? {
        return Ok(false);
    }
    let centered = json!({
        "objectId": element.object_id,
        "functionDeclaration": "function (smooth) { this.scrollIntoView({ block: 'center', inline: 'nearest', behavior: smooth ? 'smooth' : 'instant' }) }",
        "arguments": [{ "value": smooth }],
    });
    page.send(
        "Runtime.callFunctionOn",
        centered,
        element.session.as_deref(),
    )
    .await?;
    // The element is where it goes once it stays there.
    let began = Instant::now();
    let mut last = Value::Null;
    let mut still_since = Instant::now();
    while began.elapsed() < SCROLL_SETTLES_WITHIN {
        sleep(Duration::from_millis(50)).await;
        let rect = page.call_element(&element, "rect", vec![], false).await?;
        if rect != last {
            last = rect;
            still_since = Instant::now();
        } else if still_since.elapsed() >= Duration::from_millis(150) {
            break;
        }
    }
    page.release().await;
    Ok(true)
}

/// Whether, at the point an input to the element goes to, something else in its document
/// or a document around it would get the input.
async fn covered(page: &Arc<TabPage>, element: &Element) -> anyhow::Result<bool> {
    let point = page
        .call_element(element, "clickPoint", vec![v(Value::Null)], true)
        .await?;
    let (Some(x), Some(y)) = (point["x"].as_f64(), point["y"].as_f64()) else {
        return Ok(false);
    };
    let hit = page
        .call_element(element, "hitTest", vec![v(x), v(y)], true)
        .await?;
    if !matches!(hit.as_str(), Some("done" | "notconnected") | None) {
        return Ok(true);
    }
    // Something in a document around the element's frame may cover the whole frame.
    let main = page.main_frame();
    let (mut frame, mut x, mut y) = (element.frame.clone(), x, y);
    for _ in 0..16 {
        if frame == main {
            break;
        }
        let owner = page.frame_owner(&frame).await?;
        let offset = page
            .call_element(&owner, "frameOffset", vec![], false)
            .await?;
        x += offset["x"].as_f64().unwrap_or(0.0);
        y += offset["y"].as_f64().unwrap_or(0.0);
        let hit = page
            .call_element(&owner, "hitTest", vec![v(x), v(y)], true)
            .await?;
        if !matches!(hit.as_str(), Some("done" | "notconnected") | None) {
            return Ok(true);
        }
        frame = owner.frame.clone();
    }
    Ok(false)
}

/// `navigate`, which takes how long a tab it opens may sit unused besides what `browse`
/// takes: the session gives the tab that time once it is open.
pub(super) struct Navigate(pub Arc<dyn Tool>);

#[async_trait]
impl Tool for Navigate {
    fn spec(&self) -> ToolSpec {
        let mut spec = self.0.spec();
        if let Some(properties) = spec.input_schema["properties"].as_object_mut() {
            properties.insert(AUTO_CLOSE_AFTER.to_owned(), auto_close_after());
            if let Some(keep_open) = properties.get_mut("keepOpen") {
                keep_open["description"] = json!(KEEP_OPEN);
            }
        }
        spec
    }

    async fn call(&self, ctx: ToolContext, mut args: Value) -> anyhow::Result<ToolOutput> {
        // Taken by the call already; a script's call gives the tab the session's own time.
        if let Some(args) = args.as_object_mut() {
            args.remove(AUTO_CLOSE_AFTER);
        }
        self.0.call(ctx, args).await
    }
}

/// The argument that says how long a tab that is opened may sit unused.
pub(super) const AUTO_CLOSE_AFTER: &str = "autoCloseAfter";

pub(super) const KEEP_OPEN: &str = "When opening a tab: never close it as unused; it stays \
    open until an agent closes it or a person does. Where the session allows a tab no more \
    than a time, it gets that time, and the result says so.";

pub(super) fn auto_close_after() -> Value {
    json!({
        "type": "integer",
        "minimum": 1,
        "description": "When opening a tab: how many seconds it may sit unused before it \
            closes by itself; the session's own time when left out, which `tabs` tells for \
            each tab. Every call on the tab, reads included, and a person's input start its \
            time again, and it stands while a person watches or holds the tab. Ask for more \
            only where a task waits on the tab longer, and `keepOpen` only for one a person \
            is to keep. Where the session allows less, the tab gets that, and the result \
            says so.",
    })
}
