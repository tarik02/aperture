(() => {
  "use strict";
  const { req, builtin, onWindow } = window.firefoxDevTools;
  const retry = location.href;
  const query = new URLSearchParams(location.search);
  history.replaceState(null, "", location.pathname);

  function endpoint() {
    const socket = new URL("../page/", location.href);
    const secure = socket.protocol === "https:";
    const address = query.get(secure ? "wss" : "ws");
    const prefix = socket.host + socket.pathname;
    const id = address?.startsWith(prefix) ? address.slice(prefix.length).split("?")[0] : "";
    if (!/^[\w-]+$/u.test(id)) {
      throw new Error("Expected a Firefox tab in this session");
    }
    socket.pathname += id;
    socket.protocol = secure ? "wss:" : "ws:";
    if (query.has("token")) socket.searchParams.set("token", query.get("token"));
    return socket;
  }

  onWindow((win) => {
    win.addEventListener("keydown", (event) => {
      if (parent === window) return;
      const inspect = event.code === "KeyI" &&
        ((event.ctrlKey && event.shiftKey) || (event.metaKey && event.altKey));
      if (event.key === "F12" || inspect) {
        event.preventDefault();
        event.stopImmediatePropagation();
        parent.postMessage("aperture:close-inspector", "*");
      }
    }, true);
  });

  function disconnected() {
    const notice = document.createElement("p");
    notice.textContent = "Firefox Developer Tools disconnected";
    const button = document.createElement("button");
    button.textContent = "Retry";
    button.onclick = () => location.replace(retry);
    document.head.replaceChildren();
    document.body.replaceChildren(notice, button);
  }

  class Transport {
    ready() {
      this.socket = new WebSocket(endpoint());
      this.socket.onmessage = ({ data }) => {
        const packet = JSON.parse(data);
        if (this.browserId === undefined) {
          if (!Number.isSafeInteger(packet.browserId)) {
            this.close();
            return;
          }
          this.browserId = packet.browserId;
        } else {
          this.hooks.onPacket(packet);
        }
      };
      this.socket.onclose = () => {
        disconnected();
        this.hooks?.onTransportClosed();
      };
    }
    send(packet) {
      this.socket.send(JSON.stringify(packet));
    }
    close() {
      this.socket?.close();
    }
  }

  async function open(transport) {
    const { DevToolsClient } = req("devtools/client/devtools-client");
    const { CommandsFactory } = req("devtools/shared/commands/commands-factory");
    const client = new DevToolsClient(transport);
    await client.connect();
    const commands = await CommandsFactory.forRemoteTab(transport.browserId, { client });
    const EventEmitter = req("devtools/shared/event-emitter");
    const { defaultTools } = req("devtools/client/definitions");
    const tools = ["inspector", "webconsole", "jsdebugger", "netmonitor"].map((id) =>
      defaultTools.find((tool) => tool.id === id),
    );
    builtin["devtools/client/framework/devtools"] = {
      gDevTools: Object.assign(new EventEmitter(), {
        getToolDefinitionArray: () => tools,
        getToolDefinition: (id) => tools.find((tool) => tool.id === id),
        getToolboxForCommands: () => toolbox,
      }),
    };
    const { Toolbox } = req("devtools/client/framework/toolbox");
    class EmbeddedToolbox extends Toolbox {
      // The workbench already has the tab's URL and navigation buttons.
      _setDebugTargetData() {}
    }
    const toolbox = new EmbeddedToolbox({
      commands,
      selectedTool: "inspector",
      hostType: Toolbox.HostType.PAGE,
      contentWindow: window,
      frameId: 1,
    });
    toolbox._URL = location.href;
    await toolbox.open();
  }

  const transport = new Transport();
  open(transport).catch((error) => {
    console.error("Could not open Firefox Developer Tools", error);
    transport.close();
    disconnected();
  });
})();
