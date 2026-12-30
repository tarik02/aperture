const owners = new Map();
const labels = new Map();
const nonce = fetch(browser.runtime.getURL("nonce")).then((response) => response.text());

async function label(id, value) {
  if (labels.get(id) === value) return;
  labels.set(id, value);
  try {
    await browser.windows.update(id, { titlePreface: `[${await nonce}:${value ?? "-"}] ` });
  } catch {
    labels.delete(id);
  }
}

async function reconcile({ id, tabs }) {
  if (tabs.length === 1 && tabs[0].active) {
    owners.set(id, tabs[0].id);
    return label(id, tabs[0].id);
  }
  await label(id, null);
  const keep = tabs.find((tab) => tab.id === owners.get(id)) ?? tabs[0];
  for (const tab of tabs) {
    if (tab !== keep) await browser.windows.create({ tabId: tab.id });
  }
}

let running = false;
let dirty = false;
async function refresh() {
  dirty = true;
  if (running) return;
  running = true;
  try {
    while (dirty) {
      dirty = false;
      const windows = await browser.windows.getAll({ populate: true });
      if (!dirty) await Promise.allSettled(windows.map(reconcile));
    }
  } finally {
    running = false;
  }
}

// Do not wait for a move in another window before withdrawing an ambiguous label.
function changed(windowId, tabId) {
  if (owners.has(windowId) && owners.get(windowId) !== tabId) label(windowId, null);
  refresh();
}

browser.tabs.onCreated.addListener((tab) => changed(tab.windowId, tab.id));
browser.tabs.onActivated.addListener(({ windowId, tabId }) => changed(windowId, tabId));
browser.tabs.onAttached.addListener((tabId, info) => changed(info.newWindowId, tabId));
browser.windows.onRemoved.addListener((id) => {
  owners.delete(id);
  labels.delete(id);
});
for (const event of [browser.tabs.onRemoved, browser.tabs.onDetached, browser.windows.onCreated]) {
  event.addListener(refresh);
}
setInterval(refresh, 1000);
refresh();
