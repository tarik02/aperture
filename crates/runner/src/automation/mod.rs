//! Automation of the session's browser: the page, capture and script tools of `browse`, on
//! the session's targets.
//!
//! `browse` drives a tab through its DevTools session and asks for little else: a tab to
//! open, the tabs there are, and a place to keep state per tab. Its tabs are the session's
//! targets here, numbered as they are first named.
//!
//! Pointer and key input does not go to the page through DevTools, which would move nothing
//! anyone watches: it is given to the compositor as input to the target's window, so the
//! browser gets it as it gets a person's, and those who watch see it happen.

mod amend;
mod chooser;
mod files;
mod keys;
mod redaction;
mod secrets;
mod shown;
mod tab;
mod tools;

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, bail};
use aperture_runner::{Access, Area};
use async_trait::async_trait;
use browse_cdp::{Cdp, CdpTabDriver};
use browse_core::{
    Browser, HandoffResult, TabDriver, TabId, TabInfo, TabOptions, TabState, Tool, ToolContext,
    ToolOutput, ToolSpec,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    sync::{OwnedMutexGuard, watch},
    time::{Instant, sleep, timeout},
};
use tracing::warn;

use self::{
    chooser::ChooserTool,
    files::FilesTool,
    redaction::Redaction,
    secrets::{DownloadTool, FromFile, Secrets},
    tab::TabSession,
    tools::{EmulateTool, PaceTool, RecordingTool, TabsTool},
};
use crate::{
    cdp,
    files::Downloads,
    idle::{self, Ask, IdleTabs},
    live::record::Recordings,
    pace::{Pace, Paced},
    pages::Pages,
    presence::{Identity, MemberId, Membership, Presence},
    targets::{Like, Mode, Target},
};

/// Long enough for a tab the extension did not give a window to be opened again in one.
const TAB_READY_WITHIN: Duration = Duration::from_secs(25);
const LOAD_WITHIN: Duration = Duration::from_secs(30);
/// How long a page that the browser went to has to take the place of the one before it.
const COMES_WITHIN: Duration = Duration::from_secs(2);
/// A caller is in the session until they called nothing for this long: an agent thinks
/// between its calls, and is not gone meanwhile.
const CALLER_STAYS_FOR: Duration = Duration::from_secs(120);
const CALLERS_SETTLE_EVERY: Duration = Duration::from_secs(10);

/// `browse`'s recorder films the page through DevTools; the session records its targets
/// itself, under the same name. PDF needs a Labs option the session does not offer.
const LEFT_OUT: &[&str] = &["recording", "pdf"];

/// Tools that change nothing on a page, which a recording's journal leaves out.
const READS_ONLY: &[&str] = &[
    "tabs",
    "snapshot",
    "screenshot",
    "screenshot_diff",
    "console",
    "network",
    "wait_for",
    "recording",
    "pace",
    "files",
];

const INSTRUCTIONS: &str = "A browser session. Its pages are tabs: `tabs` lists them, \
    `navigate` without a `tab` opens one and returns its id, and every other tool takes \
    that `tab`. A tab is named by its number or by its DevTools target id. A tab shows its \
    pages as on a desktop or as on a phone, which `tabs` tells and sets. Read a page with \
    `snapshot`, which gives elements refs that `click`, `fill` and the other tools take, or \
    look at it with `screenshot`. `recording` films a tab into the session's files, which \
    `files` lists, and `pace` says how your pointer moves in what is filmed. A file chooser a \
    page opens is answered with `file_chooser`. A secret, such as a token or a password, goes \
    out of a page with `download` and into one with `fill`'s `value_file`, so no result \
    shows it. Secrets a result would show come back masked: `download` saves one by its \
    `sha`, and `reveal` unmasks a result. People may be watching the session and using it too: \
    while a tab is recorded or watched, act on it with the input tools, which they see, and \
    keep `eval` for reading.";

/// The tools of `browse` a session has, some with what the session does around them.
fn theirs() -> impl Iterator<Item = Arc<dyn Tool>> {
    let tools = browse_page::tools();
    let named = |name| {
        tools
            .iter()
            .find(|tool| tool.spec().name == name)
            .cloned()
            .expect("browse has this page tool")
    };
    let press = named("press");
    let hover = named("hover");
    tools
        .into_iter()
        .chain(browse_capture::tools())
        .filter(|tool| !LEFT_OUT.contains(&tool.spec().name.as_str()))
        .map(move |tool| -> Arc<dyn Tool> {
            let name = tool.spec().name;
            let tool: Arc<dyn Tool> = match name.as_str() {
                "wait_for" => Arc::new(amend::WaitFor(tool)),
                "scroll" => Arc::new(amend::Scroll(tool)),
                "snapshot" => Arc::new(amend::Snapshot(tool)),
                "eval" => Arc::new(shown::Eval(tool)),
                "navigate" => Arc::new(amend::Navigate(tool)),
                "type" => Arc::new(amend::Type {
                    typed: tool,
                    press: press.clone(),
                }),
                _ => tool,
            };
            match name.as_str() {
                "fill" | "select" | "type" | "press" => Arc::new(amend::PointToField {
                    tool,
                    hover: hover.clone(),
                }),
                _ => tool,
            }
        })
}

/// What `Automation::specs` gives, in its order, without a session: what every session
/// of this build has, for whoever lists them before one runs.
pub fn specs() -> Vec<ToolSpec> {
    let theirs: Vec<Arc<dyn Tool>> = theirs().collect();
    let amended: Vec<ToolSpec> = theirs
        .iter()
        .map(|tool| match tool.spec() {
            spec if spec.name == "emulate" => EmulateTool::described(spec),
            spec if matches!(spec.name.as_str(), "fill" | "eval") => FromFile::described(spec),
            spec => spec,
        })
        .collect();
    let eval = amended
        .iter()
        .find(|spec| spec.name == "eval")
        .expect("browse has eval");
    let download = DownloadTool::described(eval);
    [
        TabsTool::described(),
        RecordingTool::described(),
        PaceTool::described(),
        FilesTool::described(),
        ChooserTool::described(),
    ]
    .into_iter()
    .chain(amended.iter().cloned())
    .chain([download])
    .chain(browse_script::tools(&theirs).iter().map(|tool| tool.spec()))
    .map(redaction::described)
    .collect()
}

/// The session's tools, and what they act on.
///
/// Whoever calls with the session's own token is the automation itself among the session's
/// members. A caller someone vouches for is a member of their own, under their name and
/// marked as automation: one for each of them, however many connections their calls come
/// over, since one connection carries the calls of many where the control plane sends
/// them on.
pub struct Automation {
    tools: Vec<Arc<dyn Tool>>,
    session: Arc<Session>,
    files: PathBuf,
    recordings: Recordings,
    callers: Arc<Mutex<HashMap<String, Calling>>>,
    /// What moved between a page and the session's files untold, and is left out of results.
    secrets: Secrets,
    /// Secrets results showed, which are masked in them.
    redaction: Redaction,
    /// Where `eval` is watched for what it changes on a tab someone sees.
    watches: shown::Watches,
}

/// A caller as a member of the session.
struct Calling {
    name: String,
    member: Arc<Membership>,
    called: Instant,
    /// The caller's calls that act and have not ended.
    acting: Arc<AtomicUsize>,
}

impl Automation {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        browser: cdp::Client,
        targets: watch::Receiver<Vec<Target>>,
        shown: crate::targets::Tabs,
        recordings: Recordings,
        pace: Paced,
        files: PathBuf,
        downloads: Downloads,
        pages: Pages,
        presence: &Arc<Presence>,
        idle: IdleTabs,
    ) -> Self {
        let session = Arc::new(Session {
            browser,
            targets: targets.clone(),
            shown: shown.clone(),
            recordings: recordings.clone(),
            pace: pace.clone(),
            tabs: Mutex::default(),
            presence: presence.clone(),
            idle: idle.clone(),
            pages: pages.clone(),
        });
        let mut tools: Vec<Arc<dyn Tool>> = vec![
            Arc::new(TabsTool {
                targets: targets.clone(),
                shown: shown.clone(),
                idle: idle.clone(),
            }),
            Arc::new(RecordingTool(recordings.clone())),
            Arc::new(PaceTool(pace)),
            Arc::new(FilesTool {
                files: files.clone(),
                downloads: downloads.clone(),
            }),
            Arc::new(ChooserTool {
                pages,
                targets: targets.clone(),
                files: files.clone(),
            }),
        ];
        let secrets = Secrets::default();
        let redaction = Redaction::new();
        redaction::warm();
        tools.extend(theirs().map(|tool| -> Arc<dyn Tool> {
            match tool.spec().name.as_str() {
                "emulate" => Arc::new(EmulateTool {
                    inner: tool,
                    targets: targets.clone(),
                    shown: shown.clone(),
                }),
                "fill" | "eval" => Arc::new(FromFile {
                    tool,
                    files: files.clone(),
                    secrets: secrets.clone(),
                }),
                _ => tool,
            }
        }));
        let eval = tools
            .iter()
            .find(|tool| tool.spec().name == "eval")
            .cloned()
            .expect("browse has eval");
        tools.push(Arc::new(DownloadTool {
            eval,
            downloads,
            secrets: secrets.clone(),
            redaction: redaction.clone(),
        }));
        tools.extend(browse_script::tools(&tools));

        let callers: Arc<Mutex<HashMap<String, Calling>>> = Arc::default();
        let settled = Arc::downgrade(&callers);
        tokio::spawn(settle(settled));
        Self {
            tools,
            session,
            files,
            recordings,
            callers,
            secrets,
            redaction,
            watches: shown::Watches::default(),
        }
    }

    /// The member a call is made as: the automation itself for the operator, and for
    /// anyone else a member of their own. Either joins with their first call, and leaves
    /// once they have called nothing for a while: nobody is shown in a session that no
    /// automation uses.
    fn member(&self, caller: Option<&Identity>) -> (Arc<Membership>, Arc<AtomicUsize>) {
        let (subject, name) = effective_identity(caller);
        let mut callers = self.callers.lock().expect("not poisoned");
        let known = callers.get_mut(subject).filter(|known| known.name == name);
        if let Some(known) = known {
            known.called = Instant::now();
            return (known.member.clone(), known.acting.clone());
        }
        let identity = Identity {
            subject: subject.to_owned(),
            name: name.to_owned(),
            access: acting(),
            tab: None,
        };
        let member = Arc::new(self.session.presence.join(identity, true));
        let acting = Arc::new(AtomicUsize::new(0));
        let calling = Calling {
            name: name.to_owned(),
            member: member.clone(),
            called: Instant::now(),
            acting: acting.clone(),
        };
        // One who was here under another name leaves with it.
        callers.insert(subject.to_owned(), calling);
        (member, acting)
    }

    pub fn instructions(&self) -> &'static str {
        INSTRUCTIONS
    }

    pub fn specs(&self) -> Vec<ToolSpec> {
        self.tools
            .iter()
            .map(|tool| redaction::described(tool.spec()))
            .collect()
    }

    /// A scroll of the page to one of its edges, as a scroll by the distance there. To an
    /// edge, the page is put there in one step, which a recording would show as
    /// a jump; by a distance, the wheel turns in steps. None for a scroll that is to go as
    /// it is.
    async fn travel_to_edge(&self, ctx: &ToolContext, arguments: &Value) -> Option<Value> {
        let edge = arguments["to"].as_str()?;
        let tab = arguments["tab"].as_i64()?;
        let within = ["ref", "selector"]
            .iter()
            .any(|key| !arguments[*key].is_null());
        if within || !ctx.browser.human_input(tab).await {
            return None;
        }
        // A page that cannot be measured is scrolled as asked, and says what is wrong
        // with it then.
        let page = browse_page::state::tab(ctx, tab)
            .await
            .ok()?
            .page(ctx)
            .await
            .ok()?;
        let measured = page.call_helpers_fn(&page.main_frame(),
            "function () { const e = document.scrollingElement; return [e.scrollLeft, e.scrollTop, e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight]; }",
            &[], false, false).await.ok()?;
        let at = |index: usize| measured[index].as_f64();
        let (left, top, right, bottom) = (at(0)?, at(1)?, at(2)?, at(3)?);
        let (dx, dy) = match edge {
            "top" => (0.0, -top),
            "bottom" => (0.0, bottom - top),
            "left" => (-left, 0.0),
            "right" => (right - left, 0.0),
            _ => return None,
        };
        (dx.abs() >= 1.0 || dy.abs() >= 1.0)
            .then(|| json!({ "tab": tab, "deltaX": dx, "deltaY": dy }))
    }

    /// Calls a tool as `caller`, or as the operator. What goes wrong comes back as the
    /// tool's result, where a model reads it.
    pub async fn call(
        &self,
        caller: Option<&Identity>,
        name: &str,
        mut arguments: Value,
    ) -> ToolOutput {
        let Some(tool) = self.tools.iter().find(|tool| tool.spec().name == name) else {
            return ToolOutput::error(format!("no tool named {name}"));
        };
        let reveals = redaction::REVEALS.contains(&name);
        let revealed = reveals && arguments["reveal"] == json!(true);
        if reveals && let Some(arguments) = arguments.as_object_mut() {
            arguments.remove("reveal");
        }
        let annotation_moves_pointer = name == "recording"
            && (arguments["action"] == "attention"
                || (arguments["action"] == "focus" && arguments["selector"].is_string()));
        let acts = !READS_ONLY.contains(&name) || annotation_moves_pointer;
        let close_after = match close_after(name, &mut arguments) {
            Ok(asked) => asked,
            Err(err) => return ToolOutput::error(format!("{err:#}")),
        };
        let like = match opened_like(name, &arguments) {
            Ok(like) => like,
            Err(err) => return ToolOutput::error(format!("{err:#}")),
        };
        let (member, acting) = self.member(caller);
        let _lets_go = acts.then(|| LetsGo::new(&self.session.presence, member.id, acting));
        let browser = Arc::new(Acting {
            session: self.session.clone(),
            member,
            acts,
            held: tokio::sync::Mutex::new(None),
            close_after,
            like,
            notes: Mutex::default(),
        });
        let context = ToolContext {
            browser: browser.clone(),
            file_roots: vec![self.files.clone()],
        };
        // Tools take a tab by its number; a target id names one too.
        if let Some(tab) = arguments.get("tab").filter(|tab| tab.is_string()) {
            match browser.resolve_tab(tab) {
                Ok(tab) => arguments["tab"] = tab.into(),
                Err(err) => return ToolOutput::error(format!("{err:#}")),
            }
        }
        let tab = arguments.get("tab").cloned();
        if let Some(tab) = tab
            .as_ref()
            .and_then(Value::as_u64)
            .and_then(|tab| u32::try_from(tab).ok())
        {
            let open = self
                .session
                .targets
                .borrow()
                .iter()
                .any(|target| target.tab == tab);
            // A tab is used once a tool reaches it, which it does only where this caller
            // may: a call refused it leaves its clock as it was.
            if let Some(closed) = self.session.idle.closed(tab)
                && !open
            {
                return ToolOutput::error(format!(
                    "tab {tab} closed by itself after it sat unused for {}: it was at {}; \
                     open it again with `navigate`",
                    idle::spoken(closed.after),
                    closed.url
                ));
            }
        }
        let changes_view =
            name == "tabs" && matches!(arguments["action"].as_str(), Some("mode" | "viewport"));
        if annotation_moves_pointer {
            if let Ok(target) = self.recordings.annotated(arguments["id"].as_str())
                && let Ok(tab) = browser.resolve_tab(&json!(target))
                && let Ok(tab) = u32::try_from(tab)
            {
                browser.watch(tab);
            }
        } else if (acts || changes_view)
            && let Some(tab) = tab
                .as_ref()
                .and_then(Value::as_u64)
                .and_then(|tab| u32::try_from(tab).ok())
        {
            browser.watch(tab);
            if acts {
                self.session.shown.watch(tab);
                self.recordings.follow(tab).await;
            }
        }
        let started = self.recordings.now();
        if name == "scroll"
            && let Some(travel) = self.travel_to_edge(&context, &arguments).await
        {
            // The page travels there first; the call itself then finds it there, and says
            // where that is.
            if let Err(err) = tool.call(context.clone(), travel).await {
                warn!("a scroll to an edge goes there in one step: {err:#}");
            }
        }
        let seen_tab = (name == "eval")
            .then(|| tab.as_ref().and_then(Value::as_u64))
            .flatten()
            .and_then(|tab| u32::try_from(tab).ok())
            .map(|tab| {
                let seen = shown::Seen {
                    recorded: self.recordings.films(tab),
                    people: self.session.presence.people_watching(tab),
                };
                (tab, seen)
            })
            .filter(|(_, seen)| seen.by_anyone());
        let watch = match &seen_tab {
            Some((tab, _)) => self.watches.watch(&context, TabId::from(*tab)).await,
            None => None,
        };
        let mut output = match tool.call(context, arguments).await {
            Ok(output) => output,
            Err(err) => ToolOutput::error(format!("{err:#}")),
        };
        let changes = match watch {
            Some(watch) => watch.changes().await,
            None => Vec::new(),
        };
        let notes = std::mem::take(&mut *browser.notes.lock().expect("not poisoned"));
        for note in notes {
            output
                .content
                .push(browse_core::Content::Text { text: note });
        }
        // Only the text and image blocks pass through the session's redaction.
        output.structured_content = None;
        self.secrets.mask(&mut output);
        // What moved through files stays out even of a result revealed.
        let mut output = if revealed {
            output
        } else {
            self.redaction.masked(name, output)
        };
        if let Some((tab, seen)) = &seen_tab {
            shown::tell(&mut output, *tab, seen, &changes);
        }
        // A call that took long is no silence of its caller's.
        let (subject, _) = effective_identity(caller);
        if let Some(known) = self.callers.lock().expect("not poisoned").get_mut(subject) {
            known.called = Instant::now();
        }
        if acts {
            let fields = json!({ "tool": name, "ok": !output.is_error, "tab": tab });
            self.recordings.note(None, "call", started, fields);
        }
        output
    }
}

/// How long a tab a call opens may sit unused, as its arguments ask, in seconds: `navigate`
/// takes it besides what `browse` does, which it is no argument of, and `tabs` with what
/// else it takes.
fn close_after(name: &str, arguments: &mut Value) -> anyhow::Result<Ask> {
    let asked = match name {
        "navigate" => arguments
            .as_object_mut()
            .and_then(|arguments| arguments.remove(amend::AUTO_CLOSE_AFTER)),
        "tabs" => arguments.get(amend::AUTO_CLOSE_AFTER).cloned(),
        _ => None,
    };
    match asked {
        None | Some(Value::Null) => Ok(Ask::Default),
        Some(asked) => match asked.as_u64() {
            Some(seconds) if seconds > 0 => Ok(Ask::After(Duration::from_secs(seconds))),
            _ => bail!(
                "{} is a whole number of seconds, 1 or more",
                amend::AUTO_CLOSE_AFTER
            ),
        },
    }
}

/// How a tab that `tabs` opens is shown from its first page on, as its arguments ask.
fn opened_like(name: &str, arguments: &Value) -> anyhow::Result<Option<Like>> {
    if name != "tabs" || arguments["action"] != "new" {
        return Ok(None);
    }
    #[derive(Deserialize)]
    struct Asked {
        mode: Option<Mode>,
        phone: Option<bool>,
        width: Option<u32>,
        height: Option<u32>,
        scale: Option<f64>,
    }
    let asked = Asked::deserialize(arguments).context("invalid arguments")?;
    let size = match (asked.width, asked.height) {
        (Some(width), Some(height)) => Some((width, height, asked.scale)),
        (None, None) if asked.scale.is_none() => None,
        _ => bail!("pass both `width` and `height`, with `scale` or without, or none of them"),
    };
    if asked.mode.is_none() && asked.phone.is_none() && size.is_none() {
        return Ok(None);
    }
    let mode = asked.mode.unwrap_or_default();
    Ok(Some(Like::asked(mode, asked.phone == Some(true), size)))
}

/// Lets go of the keys and buttons a caller's calls left held down once the last of them
/// ends, however it ended: one that ran out of time, failed or whose caller went away
/// stops wherever it was, as between a key's press and its release, and the key would
/// stay down and repeat in whatever has focus.
struct LetsGo {
    presence: Arc<Presence>,
    member: MemberId,
    acting: Arc<AtomicUsize>,
}

impl LetsGo {
    fn new(presence: &Arc<Presence>, member: MemberId, acting: Arc<AtomicUsize>) -> Self {
        acting.fetch_add(1, Ordering::SeqCst);
        Self {
            presence: presence.clone(),
            member,
            acting,
        }
    }
}

impl Drop for LetsGo {
    fn drop(&mut self) {
        if self.acting.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.presence.let_go_of_all(self.member);
        }
    }
}

fn effective_identity(caller: Option<&Identity>) -> (&str, &str) {
    match caller.filter(|caller| !caller.is_operator()) {
        Some(caller) => (caller.subject.as_str(), caller.name.as_str()),
        None => ("agent", "Agent"),
    }
}

/// What the automation may do among the session's members, whoever it acts for: give
/// input and ask for the tabs it wants, as a person does.
fn acting() -> Access {
    Access::default().writing(Area::Input)
}

/// Lets the callers that called nothing for a while leave the session, for as long as
/// there is an automation they call.
async fn settle(callers: Weak<Mutex<HashMap<String, Calling>>>) {
    loop {
        sleep(CALLERS_SETTLE_EVERY).await;
        let Some(callers) = callers.upgrade() else {
            return;
        };
        let now = Instant::now();
        callers.lock().expect("not poisoned").retain(|_, calling| {
            // A call that is still made holds the member too.
            Arc::strong_count(&calling.member) > 1 || now - calling.called < CALLER_STAYS_FOR
        });
    }
}

struct Session {
    browser: cdp::Client,
    targets: watch::Receiver<Vec<Target>>,
    shown: crate::targets::Tabs,
    recordings: Recordings,
    pace: Paced,
    tabs: Mutex<Tabs>,
    presence: Arc<Presence>,
    idle: IdleTabs,
    pages: Pages,
}

/// The session as one of the automation's callers has it: what they do in a tab is theirs
/// among the session's members.
struct Acting {
    session: Arc<Session>,
    member: Arc<Membership>,
    acts: bool,
    held: tokio::sync::Mutex<Option<(Arc<TabSession>, OwnedMutexGuard<()>)>>,
    /// How long a tab the call opens may sit unused, as the caller asks.
    close_after: Ask,
    /// How a tab the call opens is shown, where the caller says.
    like: Option<Like>,
    /// What the caller is told besides the call's result.
    notes: Mutex<Vec<String>>,
}

impl Acting {
    fn watch(&self, tab: u32) {
        if self
            .session
            .targets
            .borrow()
            .iter()
            .any(|target| target.tab == tab)
        {
            self.session.presence.watch(self.member.id, Some(tab));
        }
    }
}

#[derive(Default)]
struct Tabs {
    by_id: HashMap<TabId, Tab>,
}

struct Tab {
    target: String,
    state: Arc<TabState>,
}

#[derive(Clone)]
struct Attachment {
    session: Arc<TabSession>,
    driver: Arc<dyn TabDriver>,
}

type Slot = Arc<tokio::sync::Mutex<Option<Attachment>>>;

async fn session_for(
    ctx: &ToolContext,
    page: &browse_page::TabPage,
) -> anyhow::Result<Arc<TabSession>> {
    let slot = ctx
        .state(page.tab())
        .await?
        .get_or_insert(Slot::default)
        .await;
    slot.lock()
        .await
        .as_ref()
        .filter(|attached| {
            Arc::ptr_eq(&attached.driver, page.driver()) && attached.session.is_attached()
        })
        .map(|attached| attached.session.clone())
        .context("the tab detached")
}

impl Session {
    /// The tab a target is, by the number the session gave it.
    fn tab_of(&self, target: &Target) -> TabId {
        let id = TabId::from(target.tab);
        let mut tabs = self.tabs.lock().expect("not poisoned");
        tabs.by_id.entry(id).or_insert_with(|| Tab {
            target: target.id.clone(),
            state: Arc::default(),
        });
        id
    }

    /// The target a tab is, while the target lasts.
    fn target_of(&self, tab: TabId) -> anyhow::Result<Target> {
        // A tab may be named by its number before anything listed it.
        let targets = self.targets.borrow().clone();
        for target in &targets {
            self.tab_of(target);
        }
        let id = self
            .tabs
            .lock()
            .expect("not poisoned")
            .by_id
            .get(&tab)
            .map(|tab| tab.target.clone())
            .with_context(|| format!("no tab {tab}; `tabs` lists the tabs there are"))?;
        self.targets
            .borrow()
            .iter()
            .find(|target| target.id == id)
            .cloned()
            .with_context(|| format!("tab {tab} is closed"))
    }

    /// The tab's DevTools session: the same one for as long as it lasts and whoever acts
    /// in the tab, as the page tools keep what they know of the page with it.
    async fn attached(&self, tab: TabId) -> anyhow::Result<Attachment> {
        let target = self.target_of(tab)?;
        let slot = self.state(tab).await?.get_or_insert(Slot::default).await;
        let mut current = slot.lock().await;
        if let Some(attached) = current.as_ref().filter(|a| a.session.is_attached()) {
            return Ok(attached.clone());
        }
        let session = TabSession::attach(
            self.browser.clone(),
            self.targets.clone(),
            self.recordings.clone(),
            self.pace.clone(),
            target.id,
            self.presence.clone(),
        )
        .await?;
        let attached = Attachment {
            driver: CdpTabDriver::new(session.clone()),
            session,
        };
        *current = Some(attached.clone());
        Ok(attached)
    }

    fn info(&self, target: &Target) -> TabInfo {
        TabInfo {
            tab: self.tab_of(target),
            url: target.url.clone(),
            title: target.title.clone(),
            lent: false,
            handoff: None,
            // The target id, which the session's other interfaces name a page by.
            chosen: Some(target.id.clone()),
            opener: None,
            last_used: None,
            busy: false,
            options: TabOptions::default(),
        }
    }

    /// Opens a tab, shown `like` that from its first page on where given, and gives it once
    /// its page has loaded.
    async fn open(&self, url: Option<&str>, like: Option<Like>) -> anyhow::Result<TabInfo> {
        let url = url.unwrap_or("about:blank");
        // A page asked for before the tab is shown as on a phone would be a desktop's.
        let first = if like.is_some_and(|like| like.mobile) {
            "about:blank"
        } else {
            url
        };
        let id = self.pages.open_at(first, like, None).await?;

        // The page is a target once its window is settled: at once where it opened in one
        // of its own, once the extension moved it to one, or once it was opened again in
        // one where the extension did not.
        let mut targets = self.targets.clone();
        let ready = async {
            loop {
                let id = self.shown.known_as(&id);
                if targets
                    .borrow_and_update()
                    .iter()
                    .any(|target| target.id == id)
                {
                    return;
                }
                if targets.changed().await.is_err() {
                    return;
                }
            }
        };
        timeout(TAB_READY_WITHIN, ready)
            .await
            .context("the new tab did not get a window of its own")?;
        let id = self.shown.known_as(&id);
        let opened = self
            .targets
            .borrow()
            .iter()
            .find(|target| target.id == id)
            .cloned();
        let opened = opened.context("the new tab closed")?;
        // What the automation opens it acts in next.
        self.shown.watch(opened.tab);
        let tab = self.tab_of(&opened);

        // A site that is slow to answer is one that is slow to load.
        let went = first != url
            && match timeout(LOAD_WITHIN, self.pages.navigate(&opened.id, url)).await {
                Ok(Ok(())) => true,
                Ok(Err(err)) => {
                    warn!("a tab that was opened did not go to its page: {err:#}");
                    false
                }
                Err(_) => false,
            };

        let cdp = self.attached(tab).await?.session;
        let deadline = Instant::now() + LOAD_WITHIN;
        // The browser answers just before the page takes the empty one's place, and the empty
        // one has loaded. An address that gives no page, as of a download, leaves it there.
        let comes_by = Instant::now() + COMES_WITHIN;
        let mut title = None;
        loop {
            let state = cdp
                .send(
                    "Runtime.evaluate",
                    json!({
                        "expression": "[document.readyState, document.URL, document.title]",
                        "returnByValue": true,
                    }),
                    None,
                )
                .await;
            let loaded = state.is_ok_and(|state| {
                let said = &state["result"]["value"];
                let came = went && said[1] != first;
                if came {
                    title = said[2].as_str().map(str::to_owned);
                }
                said[0] == "complete" && (came || !went || Instant::now() >= comes_by)
            });
            if loaded || Instant::now() >= deadline {
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
        if let Some(title) = title {
            // The browser tells of the tab apart from its page, maybe a moment later.
            let told = targets.wait_for(|all| {
                let mut shown = all.iter().filter(|target| target.id == opened.id);
                shown.all(|target| {
                    // One without a title is told of by its address.
                    let titled = match title.as_str() {
                        "" => target.title != first,
                        title => target.title == title,
                    };
                    target.url != first && titled
                })
            });
            let _ = timeout(COMES_WITHIN, told).await;
        }
        self.target_of(tab).map(|target| self.info(&target))
    }
}

#[async_trait]
impl Browser for Session {
    async fn open_tab(&self, url: Option<&str>, _options: &TabOptions) -> anyhow::Result<TabInfo> {
        self.open(url, None).await
    }

    async fn tabs(&self) -> anyhow::Result<Vec<TabInfo>> {
        let targets = self.targets.borrow().clone();
        Ok(targets.iter().map(|target| self.info(target)).collect())
    }

    async fn close_tab(&self, tab: TabId) -> anyhow::Result<()> {
        let target = self.target_of(tab)?;
        self.browser
            .call("Target.closeTarget", json!({ "targetId": target.id }))
            .await?;
        Ok(())
    }

    async fn tab_driver(&self, tab: TabId) -> anyhow::Result<Arc<dyn TabDriver>> {
        Ok(self.attached(tab).await?.driver)
    }

    async fn state(&self, tab: TabId) -> anyhow::Result<Arc<TabState>> {
        if let Ok(tab) = u32::try_from(tab) {
            self.idle.used(tab);
        }
        self.tabs
            .lock()
            .expect("not poisoned")
            .by_id
            .get(&tab)
            .map(|tab| tab.state.clone())
            .with_context(|| format!("no tab {tab}"))
    }

    async fn handoff(&self, _tab: TabId, _message: &str) -> anyhow::Result<HandoffResult> {
        bail!("this session cannot hand a tab to a person yet")
    }

    async fn human_input(&self, _tab: TabId) -> bool {
        self.pace.get() != Pace::Instant
    }

    async fn read_only(&self, _tab: TabId) -> bool {
        false
    }

    fn resolve_tab(&self, value: &Value) -> anyhow::Result<TabId> {
        if let Some(tab) = value.as_i64() {
            return Ok(tab);
        }
        let name = value
            .as_str()
            .context("tab must be a tab's number or its target id")?;
        if let Ok(tab) = name.parse() {
            return Ok(tab);
        }
        let named = self
            .targets
            .borrow()
            .iter()
            .find(|target| target.id.eq_ignore_ascii_case(name))
            .cloned();
        let Some(named) = named else {
            bail!("no tab {name}; `tabs` lists the tabs there are");
        };
        Ok(self.tab_of(&named))
    }
}

#[async_trait]
impl Browser for Acting {
    async fn open_tab(&self, url: Option<&str>, options: &TabOptions) -> anyhow::Result<TabInfo> {
        let opened = self.session.open(url, self.like).await?;
        if let Ok(tab) = u32::try_from(opened.tab) {
            self.watch(tab);
            let asked = if options.keep_open {
                Ask::Never
            } else {
                self.close_after
            };
            if let Some(note) = self.session.idle.ask(tab, asked) {
                self.notes.lock().expect("not poisoned").push(note);
            }
        }
        Ok(opened)
    }

    async fn tabs(&self) -> anyhow::Result<Vec<TabInfo>> {
        self.session.tabs().await
    }

    async fn close_tab(&self, tab: TabId) -> anyhow::Result<()> {
        self.session.close_tab(tab).await
    }

    /// The tab's one driver, which `browse` keeps its page model and snapshot
    /// refs against by handle identity. Read-only calls leave who acts in the tab alone;
    /// calls that act hold the tab's automation turn until the call ends.
    async fn tab_driver(&self, tab: TabId) -> anyhow::Result<Arc<dyn TabDriver>> {
        let Attachment {
            session: attached,
            driver,
        } = self.session.attached(tab).await?;
        if self.acts {
            let mut held = self.held.lock().await;
            let same = held
                .as_ref()
                .is_some_and(|(current, _)| Arc::ptr_eq(current, &attached));
            if !same {
                *held = None;
                let guard = attached.acting().clone().lock_owned().await;
                *held = Some((attached.clone(), guard));
            }
            attached.acts_as(self.member.id);
        }
        Ok(driver)
    }

    async fn state(&self, tab: TabId) -> anyhow::Result<Arc<TabState>> {
        self.session.state(tab).await
    }

    async fn handoff(&self, tab: TabId, message: &str) -> anyhow::Result<HandoffResult> {
        self.session.handoff(tab, message).await
    }

    // browse drops a pointer sample that waits longer than one step of the gesture.
    // Wait before the gesture starts; each input still checks the lease on delivery.
    async fn check_input(&self, tab: TabId, _action: &str) -> Result<(), String> {
        let tab = u32::try_from(tab).map_err(|_| format!("no tab {tab}"))?;
        let deadline = Instant::now() + tab::TAB_FREE_WITHIN;
        while let Some(holder) = self.session.presence.held_by_another(self.member.id, tab) {
            if Instant::now() >= deadline {
                return Err(format!(
                    "tab {tab} is driven by {holder} right now; try again when they are done"
                ));
            }
            sleep(Duration::from_millis(200)).await;
        }
        Ok(())
    }

    async fn human_input(&self, tab: TabId) -> bool {
        self.session.human_input(tab).await
    }

    async fn read_only(&self, tab: TabId) -> bool {
        self.session.read_only(tab).await
    }

    fn resolve_tab(&self, value: &Value) -> anyhow::Result<TabId> {
        self.session.resolve_tab(value)
    }
}
