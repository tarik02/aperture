//! `eval` on a tab someone sees. What a script does to a page happens with no pointer or
//! keys to see: a recording or a person watching sees fields fill and pages change by
//! themselves. A caller reads its results more closely than the tools' descriptions, so
//! an `eval` that changed such a tab says so in its result, and which tools would have
//! been seen. One that only read says nothing.

use std::{
    collections::{BTreeMap, HashMap},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use async_trait::async_trait;
use browse_core::{Content, TabId, Tool, ToolContext, ToolOutput, ToolSpec};
use browse_page::{TabPage, page::FrameInfo};
use futures_util::future::join_all;
use serde_json::{Value, json};
use tokio::time::timeout;

/// How long a frame gets to start or end its watch before it is left out.
const FRAME_ANSWERS_WITHIN: Duration = Duration::from_secs(1);
const WORLD: &str = "aperture-eval-watch";

const SEEN: &str = " What eval changes on a page happens with no pointer or keys to see: \
    while a tab is recorded or people watch it, act with click, fill, type, press, select, \
    scroll and drag, which they see, and keep eval for reading.";

/// `browse`'s `eval`, described with what it shows of what it does.
pub(super) struct Eval(pub Arc<dyn Tool>);

#[async_trait]
impl Tool for Eval {
    fn spec(&self) -> ToolSpec {
        let mut spec = self.0.spec();
        spec.description.push_str(SEEN);
        spec
    }

    async fn call(&self, ctx: ToolContext, args: Value) -> anyhow::Result<ToolOutput> {
        self.0.call(ctx, args).await
    }
}

/// Who sees a tab besides the automation.
pub(super) struct Seen {
    pub recorded: bool,
    pub people: Vec<String>,
}

impl Seen {
    pub fn by_anyone(&self) -> bool {
        self.recorded || !self.people.is_empty()
    }
}

/// The isolated worlds the watch runs in, one to a frame's document: a world made for
/// each call would stay as long as the document does.
#[derive(Default)]
pub(super) struct Worlds {
    made: Mutex<HashMap<(TabId, String, u64), i64>>,
    calls: AtomicU64,
}

/// A watch over a tab's frames for what a call changes in them.
pub(super) struct Watch {
    page: Arc<TabPage>,
    url: String,
    token: u64,
    frames: Vec<(FrameInfo, i64)>,
}

impl Worlds {
    /// Starts watching every frame of `tab` that answers; none when the tab has no page.
    pub async fn watch(&self, ctx: &ToolContext, tab: TabId) -> Option<Watch> {
        let page = browse_page::state::tab(ctx, tab)
            .await
            .ok()?
            .page(ctx)
            .await
            .ok()?;
        let token = self.calls.fetch_add(1, Ordering::Relaxed);
        let started = page.frames().into_iter().map(|frame| {
            let page = page.clone();
            async move {
                let world = self.world(&page, tab, &frame).await?;
                let expression = format!("({START})({token})");
                evaluate(&page, &frame, world, expression).await?;
                Some((frame, world))
            }
        });
        let frames = join_all(started).await.into_iter().flatten().collect();
        Some(Watch {
            url: page.main_url(),
            page,
            token,
            frames,
        })
    }

    async fn world(&self, page: &TabPage, tab: TabId, frame: &FrameInfo) -> Option<i64> {
        let key = (tab, frame.id.clone(), frame.generation);
        if let Some(world) = self.made.lock().expect("not poisoned").get(&key) {
            return Some(*world);
        }
        let asked =
            json!({ "frameId": frame.id, "worldName": WORLD, "grantUniveralAccess": false });
        let made = timeout(
            FRAME_ANSWERS_WITHIN,
            page.send("Page.createIsolatedWorld", asked, frame.session.as_deref()),
        )
        .await
        .ok()?
        .ok()?;
        let world = made["executionContextId"].as_i64()?;
        let mut worlds = self.made.lock().expect("not poisoned");
        // The documents the frame showed before are gone, and their worlds with them.
        worlds.retain(|(had, id, _), _| !(*had == tab && *id == frame.id));
        worlds.insert(key, world);
        Some(world)
    }
}

impl Watch {
    /// What changed in the tab since the watch began, as a person would tell it.
    pub async fn changes(self) -> Vec<String> {
        let ended = self.frames.iter().map(|(frame, world)| {
            let expression = format!("({END})({})", self.token);
            evaluate(&self.page, frame, *world, expression)
        });
        let mut events: BTreeMap<String, u64> = BTreeMap::new();
        let (mut fields, mut focused, mut scrolled, mut navigated) = (0, false, false, false);
        for ended in join_all(ended).await.into_iter().flatten() {
            if let Some(counted) = ended["events"].as_object() {
                for (kind, count) in counted {
                    *events.entry(kind.clone()).or_default() += count.as_u64().unwrap_or(0);
                }
            }
            fields += ended["fields"].as_u64().unwrap_or(0);
            focused |= ended["focused"] == json!(true);
            scrolled |= ended["scrolled"] == json!(true);
            navigated |= ended["url"] == json!(true);
        }
        navigated |= self.page.main_url() != self.url;

        let mut changes = Vec::new();
        if !events.is_empty() {
            let events: Vec<String> = events
                .into_iter()
                .map(|(kind, count)| match count {
                    1 => kind,
                    count => format!("{kind} ×{count}"),
                })
                .collect();
            changes.push(format!("fired {} events from script", events.join(", ")));
        }
        match fields {
            0 => {}
            1 => changes.push("changed a field's value".into()),
            fields => changes.push(format!("changed {fields} fields' values")),
        }
        if focused {
            changes.push("moved the focus".into());
        }
        if scrolled {
            changes.push("scrolled the page".into());
        }
        if navigated {
            changes.push("changed the page's address".into());
        }
        changes
    }
}

/// Adds to an `eval`'s result what it changed where it was seen.
pub(super) fn tell(output: &mut ToolOutput, tab: u32, seen: &Seen, changes: &[String]) {
    if changes.is_empty() {
        return;
    }
    let who = match (seen.recorded, seen.people.as_slice()) {
        (true, []) => "is being recorded".to_owned(),
        (false, people) => format!("is watched by {}", people.join(", ")),
        (true, people) => format!("is being recorded and watched by {}", people.join(", ")),
    };
    let text = format!(
        "Note: tab {tab} {who}. This eval {}: it showed on screen with no pointer or keys. \
         Do what they should see with click, fill, type, press, select, scroll and drag; \
         keep eval for reading the page.",
        changes.join("; ")
    );
    output.content.push(Content::Text { text });
}

async fn evaluate(
    page: &TabPage,
    frame: &FrameInfo,
    world: i64,
    expression: String,
) -> Option<Value> {
    let asked = json!({
        "expression": expression,
        "contextId": world,
        "awaitPromise": true,
        "returnByValue": true,
    });
    let answer = timeout(
        FRAME_ANSWERS_WITHIN,
        page.send("Runtime.evaluate", asked, frame.session.as_deref()),
    )
    .await
    .ok()?
    .ok()?;
    if answer.get("exceptionDetails").is_some() {
        return None;
    }
    Some(answer["result"]["value"].clone())
}

/// Starts watching the frame's document for call `token`. Events reach listeners of every
/// world, so the page's own and `browse`'s scripts are seen from here; a value set without
/// an event, a focus and a scroll are told by how things were before.
const START: &str = r#"(token) => {
  const watch = (globalThis.__apertureWatch ??= (() => {
    const calls = new Map();
    const kinds = [
      "click", "dblclick", "contextmenu", "mousedown", "mouseup", "pointerdown", "pointerup",
      "keydown", "keyup", "keypress", "beforeinput", "input", "change", "submit", "reset",
      "paste", "drop", "wheel",
    ];
    for (const kind of kinds) {
      addEventListener(kind, (event) => {
        if (event.isTrusted) return;
        for (const call of calls.values()) {
          call.events[event.type] = (call.events[event.type] ?? 0) + 1;
        }
      }, true);
    }
    const valueOf = (field) =>
      field.type === "checkbox" || field.type === "radio" ? String(field.checked) : field.value;
    return { calls, valueOf };
  })());
  const fields = Array.from(document.querySelectorAll("input, textarea, select"))
    .slice(0, 5000)
    .map((field) => [field, watch.valueOf(field)]);
  watch.calls.set(token, {
    events: {},
    fields,
    active: document.activeElement,
    x: scrollX,
    y: scrollY,
    url: location.href,
  });
  return true;
}"#;

/// Ends the watch of call `token`, once the frame painted what it did.
const END: &str = r#"async (token) => {
  const watch = globalThis.__apertureWatch;
  const call = watch?.calls.get(token);
  if (!call) return null;
  await new Promise((done) => {
    requestAnimationFrame(done);
    setTimeout(done, 100);
  });
  watch.calls.delete(token);
  let fields = 0;
  for (const [field, value] of call.fields) {
    if (field.isConnected && watch.valueOf(field) !== value) fields += 1;
  }
  return {
    events: call.events,
    fields,
    focused: document.activeElement !== call.active,
    scrolled: scrollX !== call.x || scrollY !== call.y,
    url: location.href !== call.url,
  };
}"#;
