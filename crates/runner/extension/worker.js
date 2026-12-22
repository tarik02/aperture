// The session's runner, through the native messaging host. A request is answered; what is
// told is not.
const HOST = "me.tarik02.aperture.session";

let host = null;
let requests = 0;
const pending = new Map();
const connected = () => {
  if (host !== null) return host;
  host = chrome.runtime.connectNative(HOST);
  host.onMessage.addListener((answer) => {
    const waiting = pending.get(answer?.id);
    if (!waiting) return;
    pending.delete(answer.id);
    if (answer.ok) waiting.resolve();
    else waiting.reject(new Error(answer.error ?? "the session refused"));
  });
  host.onDisconnect.addListener(() => {
    const error = new Error(chrome.runtime.lastError?.message ?? "the session's host disconnected");
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
    host = null;
  });
  return host;
};
const request = (message) =>
  new Promise((resolve, reject) => {
    const id = String(++requests);
    pending.set(id, { resolve, reject });
    try {
      connected().postMessage({ ...message, id });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
const tell = (message) => {
  try {
    connected().postMessage(message);
  } catch {
    // Said again by whoever still has it to say, once the host is back.
  }
};
const quietly = (attempt) => attempt.catch(() => {});

// A window per page. Exactly one page's tab is in each window the session knows, which it
// shows as a target of its own: other tabs move to windows of their own, and so does the
// tab of a popup a page opened, which keeps its opener. A link that opens a new tab opens
// in a window of its own from the start, where the page lets it (see `links.js`).
const MARKER = chrome.runtime.getURL("marker.html");
// The tab of a window that is bound before the tab it is for is known.
const NO_TAB = -1;
const address = (tab) => tab.url ?? tab.pendingUrl ?? "";
// The placeholder a window is created with.
const isMarker = (tab) => Boolean(tab.id && address(tab).startsWith(MARKER));
// A tab a page opened has no address until its first response arrives, and still counts:
// left in its opener's window, it would keep that window from settling while it loads.
const isPage = (tab) => Boolean(tab.id) && !isMarker(tab);

// Window to the one tab it holds. In session storage, which outlives the worker.
const known = async () => {
  const { managedWindows } = await chrome.storage.session.get("managedWindows");
  return managedWindows && typeof managedWindows === "object" ? { ...managedWindows } : {};
};
const keep = (windows) => chrome.storage.session.set({ managedWindows: windows });

// Opens a window on `url` and binds it to `tabId`, or to the tab it opens with where that
// is none. The session finds the window's surface by the nonce before the window opens.
// Each step undoes those before it when a later one fails.
const bound = async (url, tabId, openerTabId) => {
  const nonce = crypto.randomUUID();
  const cancel = () => quietly(request({ type: "binding.cancel", nonce }));
  await request({ type: "binding.prepare", nonce });
  let made;
  try {
    made = await chrome.windows.create({ url, type: "normal", focused: false });
    if (made?.id === undefined || made.tabs?.[0]?.id === undefined) throw new Error("no window was made for the page");
  } catch (error) {
    await cancel();
    throw error;
  }
  try {
    await request({ type: "binding.bind", nonce, windowId: made.id, tabId: tabId ?? made.tabs[0].id, openerTabId });
  } catch (error) {
    await Promise.all([quietly(chrome.windows.remove(made.id)), cancel()]);
    throw error;
  }
  return { window: made.id, first: made.tabs[0].id };
};

// A window on the marker page, bound and waiting for the next tab, so that a tab moves
// without waiting for a window to open. Only in this worker's memory: the window a worker
// that stopped kept is closed as any other that holds nothing.
let spare = null;
// When to try again to keep one, after the last try failed: a window opened and closed
// again in the try is itself what starts the next pass.
const SPARE_AFTER_FAILURE_MS = 10_000;
let spareAgainAt = 0;
// Gives the spare window to `tabId`, or nothing where there is none, or the session
// refuses it to the tab.
const takeSpare = async (tabId, openerTabId) => {
  const taken = spare;
  spare = null;
  if (taken === null) return null;
  try {
    await request({ type: "window.claim", windowId: taken.window, tabId, openerTabId });
    return taken;
  } catch (error) {
    console.error("the window kept ready was refused", error);
    await quietly(chrome.windows.remove(taken.window));
    return null;
  }
};

// Moves a tab into a window of its own.
const give = async (tab, windows) => {
  // The browser still tells which tab opened one that has no `window.opener`, as one a
  // link opened with Ctrl held in a page `links.js` is not in.
  const { window, first: marker } =
    (await takeSpare(tab.id, tab.openerTabId)) ?? (await bound(MARKER, tab.id, tab.openerTabId));
  const dropMarker = () => quietly(chrome.tabs.remove(marker));
  try {
    await chrome.tabs.move(tab.id, { windowId: window, index: -1 });
  } catch (error) {
    await Promise.all([dropMarker(), quietly(request({ type: "window.closed", windowId: window })), quietly(chrome.windows.remove(window))]);
    throw error;
  }
  try {
    await chrome.tabs.update(tab.id, { active: true });
  } finally {
    await dropMarker();
  }
  windows[String(window)] = tab.id;
  await request({ type: "window.settled", windowId: window, tabId: tab.id });
};

// Opens `url` in a window of its own, for the page in `opener`. Throws only where nothing
// was opened.
const openFor = async (url, opener) => {
  let window;
  let tab;
  const taken = spare;
  if (taken !== null) {
    spare = null;
    const made = await chrome.tabs.create({ windowId: taken.window, url, active: true }).catch(() => null);
    if (made?.id === undefined) {
      await quietly(chrome.windows.remove(taken.window));
    } else {
      window = taken.window;
      tab = made.id;
      try {
        await request({ type: "window.claim", windowId: window, tabId: tab, openerTabId: opener });
      } catch (error) {
        // The tab stays where it opened, and moves as any other.
        console.error("the window kept ready was refused", error);
        return;
      }
      await quietly(chrome.tabs.remove(taken.first));
    }
  }
  if (window === undefined) ({ window, first: tab } = await bound(url, undefined, opener));
  const windows = await known();
  windows[String(window)] = tab;
  await keep(windows);
  await request({ type: "window.settled", windowId: window, tabId: tab }).catch((error) =>
    console.error("failed to settle a window opened for a link", error),
  );
};

// Whether the session opened the window for its one tab: then the tab stays where it is.
const claimed = (window, tab) =>
  request({ type: "window.claim", windowId: window, tabId: tab.id }).then(
    () => true,
    () => false,
  );

const settle = async () => {
  const windows = await known();
  const open = await chrome.windows.getAll({ populate: true, windowTypes: ["normal", "popup"] });
  const here = new Set(open.map((window) => String(window.id)));
  for (const window of Object.keys(windows)) {
    if (!here.has(window)) delete windows[window];
  }
  // A tab the browser opened in the window kept ready makes it a window as any other.
  let kept = open.find((window) => window.id === spare?.window);
  if (kept === undefined || kept.tabs?.some(isPage)) {
    spare = null;
    kept = undefined;
  }
  for (const window of open) {
    // Seen as it was before this pass gave any tab a window: the window kept ready may
    // hold one by now.
    if (window.id === undefined || window === kept) continue;
    const tabs = window.tabs ?? [];
    const pages = tabs.filter(isPage);
    if (pages.length === 0) {
      if (tabs.some(isMarker)) await quietly(chrome.windows.remove(window.id));
      continue;
    }
    let own = pages.find((tab) => tab.id === windows[String(window.id)]);
    if (own === undefined && windows[String(window.id)] === undefined && pages.length === 1 && (await claimed(window.id, pages[0]))) {
      [own] = pages;
      windows[String(window.id)] = own.id;
    }
    // The window goes on showing its page while a tab that opened beside it moves out.
    if (own !== undefined && !own.active) await quietly(chrome.tabs.update(own.id, { active: true }));
    for (const tab of pages) {
      if (tab !== own) await give(tab, windows);
    }
    if (!own) continue;
    await Promise.all(tabs.filter(isMarker).map((tab) => quietly(chrome.tabs.remove(tab.id))));
    await request({ type: "window.settled", windowId: window.id, tabId: own.id });
  }
  await keep(windows);
  // Without one, the next tab waits for a window to open.
  if (spare === null && Date.now() >= spareAgainAt) {
    spare = await bound(MARKER, NO_TAB).catch(() => {
      spareAgainAt = Date.now() + SPARE_AFTER_FAILURE_MS;
      return null;
    });
  }
};

// Window work happens one piece at a time: a pass, or a link opening. Bursts of tab
// events settle into one pass, and a failed pass runs again after the next quiet moment.
let chain = Promise.resolve();
const serially = (job) => {
  const run = chain.then(job);
  chain = run.catch(() => {});
  return run;
};
let quiet = null;
let queued = false;
const pass = () => {
  clearTimeout(quiet);
  if (queued) return;
  queued = true;
  serially(() => {
    queued = false;
    return settle();
  }).catch((error) => {
    console.error("failed to give every page its window", error);
    soon();
  });
};
const soon = () => {
  clearTimeout(quiet);
  quiet = setTimeout(pass, 25);
};

const forget = async (window) => {
  const windows = await known();
  delete windows[String(window)];
  await keep(windows);
  await request({ type: "window.closed", windowId: window });
};

// The sound of each tab, apart from the others. The page that holds the taps: a worker
// has no media of its own.
let holder = null;
const held = () => {
  holder ??= chrome.offscreen
    .hasDocument()
    .then((there) => there || chrome.offscreen.createDocument({ url: "taps.html", reasons: ["USER_MEDIA"], justification: "the sound of each tab" }));
  return holder;
};

// What the session's runner wrote next to this script when it started the browser.
const options = fetch(chrome.runtime.getURL("options.json")).then((answer) => answer.json()).catch(() => ({}));

// The tabs that are tapped or about to be.
const tapped = new Set();
const tap = async (tab) => {
  if (!(await options).sound) return;
  if (tab.id === undefined || isMarker(tab) || tapped.has(tab.id)) return;
  tapped.add(tab.id);
  try {
    await held();
    const stream = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const answer = await chrome.runtime.sendMessage({ tap: stream, tab: tab.id });
    if (!answer?.tapped) throw new Error(answer?.error ?? "the tap did not start");
  } catch (error) {
    tapped.delete(tab.id);
    // A tab that is gone already was not for hearing.
    if (await chrome.tabs.get(tab.id).catch(() => null)) {
      tell({ type: "sound.refused", tabId: tab.id, error: String(error?.message ?? error) });
    }
  }
};

// A profile keeps the worker of the build that ran in it last, whose script has another
// name, as the active one until this one takes its place. Chromium refuses to start that
// one, whose script the manifest no longer names, and this one would wait behind it for
// as long as a page of the extension it holds is open, such as the one that holds the
// taps: every event until the browser restarts would go to a worker that never starts.
self.addEventListener("install", () => self.skipWaiting());

// Chromium only delivers the events that woke the worker to listeners added while the
// script first runs, so these are added here, at once.
chrome.runtime.onConnect.addListener((taps) => {
  taps.onMessage.addListener((message) => {
    if (message.type === "sound.untapped") tapped.delete(message.tabId);
    tell(message);
  });
});
chrome.runtime.onInstalled.addListener(soon);
chrome.runtime.onStartup.addListener(soon);
// A tab moves out of its opener's window at once: the window shows it until it does.
chrome.tabs.onCreated.addListener((tab) => {
  pass();
  tap(tab);
});
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  soon();
  if (change.url !== undefined || change.status === "complete") tap(tab);
});
// A link a page asks to open in a new tab, from `links.js`. Where no window could be
// opened for it, it opens beside the page, and moves out as any tab does.
chrome.runtime.onMessage.addListener((message, sender) => {
  const opener = sender.tab;
  if (typeof message?.open !== "string" || opener?.id === undefined) return false;
  serially(() => openFor(message.open, opener.id)).catch((error) => {
    console.error("failed to open a link in a window of its own", error);
    return quietly(chrome.tabs.create({ url: message.open, windowId: opener.windowId, openerTabId: opener.id, active: false }));
  });
  return false;
});
chrome.tabs.onReplaced.addListener((added) => chrome.tabs.get(added).then(tap, () => {}));
chrome.tabs.onAttached.addListener(soon);
chrome.tabs.onDetached.addListener(soon);
chrome.tabs.onRemoved.addListener(soon);
chrome.windows.onCreated.addListener(soon);
chrome.windows.onRemoved.addListener((window) => {
  forget(window).catch((error) => console.error("failed to say a window closed", error));
  soon();
});
soon();
chrome.tabs.query({}).then((tabs) => tabs.forEach(tap));
