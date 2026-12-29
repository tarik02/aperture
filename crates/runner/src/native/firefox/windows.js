const owners = new Map();
const labels = new Map();
const nonce = fetch(browser.runtime.getURL("nonce")).then((response) => response.text());

async function reconcile({ id, tabs }) {
  const sole = tabs.length === 1 ? tabs[0].id : null;
  if (labels.get(id) !== sole) {
    await browser.windows.update(id, { titlePreface: `[${await nonce}:${sole ?? "-"}] ` });
    labels.set(id, sole);
  }
  if (sole !== null) {
    owners.set(id, sole);
  } else {
    const keep = tabs.find((tab) => tab.id === owners.get(id)) ?? tabs[0];
    for (const tab of tabs) {
      if (tab !== keep) await browser.windows.create({ tabId: tab.id });
    }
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
      await Promise.allSettled(windows.map(reconcile));
    }
  } finally {
    running = false;
  }
}

browser.windows.onRemoved.addListener((id) => {
  owners.delete(id);
  labels.delete(id);
});
for (const event of [browser.tabs.onCreated, browser.tabs.onRemoved, browser.tabs.onAttached,
  browser.tabs.onDetached, browser.windows.onCreated]) {
  event.addListener(refresh);
}
setInterval(refresh, 1000);
refresh();
