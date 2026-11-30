// A link that would open a new tab is opened by the session's worker in a window of its
// own instead, so that it never shows in its opener's window for the moment it takes to
// move out. Only links whose page cannot reach it: one that opens with its opener, a
// script's `window.open` and a form are left to the browser, and their tabs move.

const linkOf = (event) =>
  event
    .composedPath()
    .find((node) => (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement) && node.hasAttribute("href"));

const opensTab = (event, link) => {
  const target = (link.target || document.querySelector("base[target]")?.target || "").toLowerCase();
  if (event.type === "auxclick") return event.button === 1;
  if (event.button !== 0) return false;
  return event.ctrlKey || event.metaKey || event.shiftKey || target === "_blank";
};

const open = (event) => {
  if (event.defaultPrevented || event.altKey) return;
  const link = linkOf(event);
  if (link === undefined || link.hasAttribute("download") || link.relList.contains("opener")) return;
  if (!opensTab(event, link)) return;
  const url = link.href;
  if (!/^https?:/i.test(url)) return;
  event.preventDefault();
  chrome.runtime.sendMessage({ open: url }).catch(() => window.open(url, "_blank", "noopener"));
};

// On the window as the event bubbles, so that a page that handles the press on the way
// there, as one that routes its links itself does, is left to.
addEventListener("click", open);
addEventListener("auxclick", open);
