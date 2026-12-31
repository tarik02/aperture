InspectorFrontendHost.connect = function () {
  const retry = location.href;
  const socket = new WebSocket(apertureInspectorURL());
  let busy = false;
  socket.onopen = () => {
    this._socket = socket;
    this._sendPendingMessagesToBackendIfNeeded();
  };
  socket.onmessage = ({ data }) => {
    if (data === "busy") {
      busy = true;
    } else {
      InspectorBackend.dispatch(data);
    }
  };
  socket.onclose = () => {
    this._socket = null;
    const notice = document.createElement("p");
    notice.textContent = busy ? "Inspector already open for this tab" : "Inspector disconnected";
    const button = document.createElement("button");
    button.textContent = "Retry";
    button.onclick = () => location.replace(retry);
    document.head.replaceChildren();
    document.body.replaceChildren(notice, button);
  };
};
WI.sharedApp = new WI.AppController();
WI.sharedApp.initialize();
