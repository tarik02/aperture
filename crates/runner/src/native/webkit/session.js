Object.defineProperties(window, {
  localStorage: { value: undefined },
  indexedDB: { value: undefined },
});

function apertureInspectorURL() {
  const query = new URLSearchParams(location.search);
  const secure = location.protocol === "https:";
  const socket = new URL("../page/", location.href);
  const prefix = socket.host + socket.pathname;
  const address = query.get(secure ? "wss" : "ws");
  if (!address?.startsWith(prefix)) {
    throw new Error("Expected a socket of this session");
  }
  const view = address.slice(prefix.length).split("?")[0];
  if (!/^[a-f0-9]{32}$/u.test(view)) {
    throw new Error("Expected a WebKit view");
  }
  socket.pathname += view;
  socket.protocol = secure ? "wss:" : "ws:";
  if (query.has("token")) {
    socket.searchParams.set("token", query.get("token"));
  }
  history.replaceState(null, "", location.pathname);
  return socket.href;
}

window.addEventListener(
  "keydown",
  (event) => {
    if (window.parent === window) {
      return;
    }
    const inspect =
      event.code === "KeyI" &&
      ((event.ctrlKey && event.shiftKey) || (event.metaKey && event.altKey));
    if (event.key === "F12" || inspect) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.parent.postMessage("aperture:close-inspector", "*");
    }
  },
  true,
);
