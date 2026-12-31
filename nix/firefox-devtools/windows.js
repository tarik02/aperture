const listeners = new Set();
const installed = new WeakSet();
const Glean = new Proxy(noop, { get: () => Glean });

class ChromeWorker extends Worker {
  constructor(url) {
    if (url === "resource://devtools/client/shared/source-map-loader/worker.js") {
      super($assetRoot + "maps.js");
    } else if (url === "resource://devtools/client/netmonitor/src/workers/search/worker.js") {
      super($assetRoot + "network-search.js");
    } else if (
      /^resource:\/\/devtools\/client\/debugger\/dist\/(parser|pretty-print|search)-worker\.js$/.test(
        url,
      )
    ) {
      super($assetRoot + url.split("/").pop());
    } else {
      throw Error(`Unsupported worker: ${url}`);
    }
  }
}

function install(w) {
  if (installed.has(w.document)) return;
  installed.add(w.document);
  for (const panel of ["netmonitor", "debugger"]) {
    if (w.location.href.split(/[?#]/)[0] === `${$assetRoot}content/${panel}/index.html`) {
      realms.set(`devtools/client/${panel}/src/`, w);
    }
  }
  Object.assign(w, {
    ChromeUtils,
    ChromeWorker,
    firefoxDevTools: { install },
    loader,
    Services: window.Services,
    Cc,
    Ci,
    Cu,
    Components,
    Glean,
    InspectorUtils: window.InspectorUtils,
    InspectorCSSParser: window.InspectorCSSParser,
    require: req,
    wrappedJSObject: w,
    dump: console.log,
    isWorker: false,
    setImmediate: w.setTimeout,
    clearImmediate: w.clearTimeout,
    windowRoot: window,
    docShell: { chromeEventHandler: w },
    windowUtils: {
      getBoundsWithoutFlushing: (el) => el.getBoundingClientRect(),
      getScrollbarSize: () => ({ width: 0, height: 0 }),
    },
    browsingContext: {
      get isActive() {
        return !w.document.hidden;
      },
    },
  });
  w.console.createInstance = () => ({
    ...w.console,
    shouldLog: () => false,
    debug: noop,
    trace: noop,
    log: noop,
  });
  for (const type of [
    w.URL,
    w.Node,
    w.Window,
    w.Element,
    w.HTMLElement,
    w.Event,
    w.MouseEvent,
    w.KeyboardEvent,
    w.Document,
  ]) {
    type.isInstance = (obj) =>
      obj instanceof type || obj instanceof (obj?.ownerDocument?.defaultView?.[type.name] || type);
  }
  for (const key of ["originalTarget", "explicitOriginalTarget"]) {
    if (!(key in w.Event.prototype)) {
      Object.defineProperty(w.Event.prototype, key, {
        get() {
          return this.target;
        },
      });
    }
  }
  w.Element.prototype.getBoxQuads ??= function ({ relativeTo } = {}) {
    const bounds = this.getBoundingClientRect();
    const target = relativeTo?.ownerDocument ?? relativeTo ?? this.ownerDocument;
    let win = this.ownerDocument.defaultView;
    while (win.document !== target && win !== window && win.frameElement) {
      const frame = win.frameElement.getBoundingClientRect();
      bounds.x += frame.left;
      bounds.y += frame.top;
      win = win.parent;
    }
    return [{ getBounds: () => bounds }];
  };
  const doc = w.document;
  doc.nodePrincipal = { isSystemPrincipal: false };
  doc.createXULElement = (tag) => {
    const el = doc.createElement(["vbox", "hbox", "box"].includes(tag) ? "div" : tag);
    el.dataset.xul = tag;
    return el;
  };
  doc.createXULElementNS = (_, tag) => doc.createElement(tag);
  Object.defineProperty(w.HTMLElement.prototype, "collapsed", {
    get() {
      return this.getAttribute("collapsed") === "true";
    },
    set(value) {
      if (value) this.setAttribute("collapsed", "true");
      else this.removeAttribute("collapsed");
    },
  });
  Object.defineProperties(w.Node.prototype, {
    documentGlobal: {
      get() {
        return this.ownerGlobal;
      },
    },
    ownerGlobal: {
      get() {
        return this.ownerDocument?.defaultView ?? this.defaultView;
      },
    },
    wrappedJSObject: {
      get() {
        return this;
      },
    },
  });
  for (const fn of listeners) fn(w);
}

builtin["devtools/shared/dom-helpers"] = {
  DOMHelpers: {
    onceDOMReady(w, fn, url) {
      const ready = () => {
        install(w);
        fn();
      };
      if (w.document.readyState !== "loading" && (w === window || w.location.href === url)) {
        queueMicrotask(ready);
      } else if (w === window) {
        w.addEventListener("DOMContentLoaded", ready, { once: true });
      } else {
        w.frameElement.addEventListener("load", ready, { once: true });
      }
    },
  },
};

install(window);
window.firefoxDevTools = {
  req,
  builtin,
  install,
  onWindow(fn) {
    listeners.add(fn);
    fn(window);
  },
};
