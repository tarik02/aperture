const noop = () => {};
const run = (job) => (typeof job === "function" ? job() : job.run());

function lazy(obj, name, fn) {
  Object.defineProperty(obj, name, {
    configurable: true,
    enumerable: true,
    get() {
      delete obj[name];
      const value = fn.call(obj);
      Object.defineProperty(obj, name, { value, configurable: true, writable: true });
      return value;
    },
  });
}

const loader = {
  id: 1,
  lazyGetter: lazy,
  lazyRequireGetter(obj, names, id, pick) {
    for (const name of [names].flat()) {
      lazy(obj, name, () => (pick ? req(id)[name] : req(id || name)));
    }
  },
  lazyServiceGetter(obj, name, id) {
    lazy(obj, name, () => Cc[id].getService());
  },
};

window.Services = {
  prefs,
  appinfo: { OS: "Linux", version, processType: 0 },
  obs: { addObserver: noop, removeObserver: noop, notifyObservers: noop },
  locale: {
    appLocaleAsBCP47: "en-US",
    appLocalesAsBCP47: ["en-US"],
    appLocalesAsLangTags: ["en-US"],
    isAppLocaleRTL: false,
  },
  tm: {
    dispatchToMainThread: (job) => setTimeout(() => run(job)),
    dispatchToMainThreadWithMicroTask: (job) => queueMicrotask(() => run(job)),
    idleDispatchToMainThread: (job) => requestIdleCallback(() => run(job)),
  },
  focus: {
    get focusedWindow() {
      return window;
    },
    get focusedElement() {
      return document.activeElement;
    },
  },
  io: {
    newURI(spec) {
      const uri = new URL(spec);
      return Object.assign(uri, {
        spec,
        scheme: uri.protocol.slice(0, -1),
        filePath: uri.pathname,
        displaySpec: spec,
      });
    },
  },
  scriptloader: {
    loadSubScript(url, w) {
      if (url.endsWith("/codemirror.bundle.js") && w.CodeMirror) return;
      throw Error(`Missing subscript: ${url}`);
    },
  },
  console: { logStringMessage: console.log, logMessage: console.log },
  wm: { getMostRecentWindow: () => window },
  sysinfo: { getProperty: () => "" },
  uuid: { generateUUID: () => `{${crypto.randomUUID()}}` },
  profiler: { IsActive: () => false },
};

const Cu = {
  now: () => performance.now(),
  getGlobalForObject: (obj) => obj?.ownerGlobal || window,
  callFunctionWithAsyncStack: (fn) => fn(),
  reportError: console.error,
  waiveXrays: (obj) => obj,
  unwaiveXrays: (obj) => obj,
  cloneInto: (obj) => structuredClone(obj),
  isDeadWrapper: () => false,
};
const Ci = new Proxy(
  { nsIDOMNode: Node, nsIDOMWindow: Window, nsIDOMKeyEvent: KeyboardEvent },
  { get: (target, key) => (target[key] ??= class {}) },
);
const services = {
  "@mozilla.org/devtools/startup-clh;1": {
    wrappedJSObject: { isDevToolsUser: () => true, KeyShortcuts: [] },
  },
  "@mozilla.org/network/idn-service;1": {
    convertACEtoUTF8: (s) => s,
    convertToDisplayIDN: (s) => s,
    convertUTF8toACE: (s) => new URL(`https://${s}`).hostname,
  },
};
const Cc = new Proxy(Object.create(null), {
  get: (_, id) => ({
    getService() {
      if (!Object.hasOwn(services, id)) throw Error(`Missing service: ${String(id)}`);
      return services[id];
    },
    createInstance() {
      if (id === "@mozilla.org/supports-string;1") return {};
      return this.getService();
    },
  }),
});
const Components = {
  stack: {
    get formattedStack() {
      return new Error().stack;
    },
    caller: null,
  },
  utils: Cu,
  interfaces: Ci,
  classes: Cc,
};

const es = {
  "AppConstants.sys.mjs": {
    AppConstants: {
      platform: "linux",
      MOZ_APP_VERSION: version,
      MOZ_DEV_EDITION: false,
      RELEASE_OR_BETA: true,
    },
  },
  "Loader.sys.mjs": { loader, require: req },
  "browser-loader.sys.mjs": { BrowserLoader: () => ({ require: req, loader, ...loader }) },
  "Timer.sys.mjs": { setTimeout, clearTimeout, setInterval, clearInterval },
  "ObjectUtils.sys.mjs": {
    ObjectUtils: { deepEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  },
  "XPCOMUtils.sys.mjs": {
    XPCOMUtils: {
      defineLazyServiceGetter: (...args) => loader.lazyServiceGetter(...args),
      defineLazyPreferenceGetter: (obj, key, pref, def) =>
        Object.defineProperty(obj, key, {
          get: () => overrides.get(pref) ?? defaults[pref] ?? def,
        }),
    },
  },
  "AddonManager.sys.mjs": {
    AddonManager: {
      addAddonListener: noop,
      removeAddonListener: noop,
      getAddonByID: async () => null,
    },
  },
  "remote-settings.sys.mjs": { RemoteSettings: () => ({ get: async () => [] }) },
};
const ChromeUtils = {
  defineLazyGetter: lazy,
  importESModule(path) {
    const file = path.split("/").pop();
    if (Object.hasOwn(es, file)) return es[file];
    if (file === "colorpicker-common.mjs" || file === "BinarySearch.sys.mjs") return req(file);
    if (path.includes("shared/vendor/react")) {
      const api = req(path);
      return { default: api, ...api };
    }
    if (path.startsWith("resource://devtools/")) return req(path);
    throw Error(`Missing ES module: ${path}`);
  },
  defineESModuleGetters(obj, imports) {
    for (const [name, path] of Object.entries(imports)) {
      lazy(obj, name, () => ChromeUtils.importESModule(path)[name]);
    }
  },
  generateQI: () =>
    function () {
      return this;
    },
  getClassName: (obj) => Object.prototype.toString.call(obj).slice(8, -1),
  isDOMObject: (obj) => obj instanceof Node,
  idleDispatch: (fn) => requestIdleCallback(fn),
  now: Cu.now,
  addProfilerMarker: noop,
  isProfilerActive: () => false,
  getCurrentTime: Cu.now,
};

Object.assign(builtin, {
  chrome: { Cc, Ci, Cu, Cr: {}, components: Components },
  "@loader/unload": {},
  "@loader/options": {},
  Promise,
  Debugger: { isCompilableUnit: (code) => !/[({[=+]\s*$/.test(code) },
  "devtools/server/devtools-server": {
    DevToolsServer: {
      LONG_STRING_LENGTH: 10000,
      LONG_STRING_INITIAL_LENGTH: 1000,
      LONG_STRING_READ_LENGTH: 65536,
    },
  },
  "gre/modules/AppConstants.sys.mjs": es["AppConstants.sys.mjs"],
  "devtools/client/devtools-experimental-prefs": { isAnyPreferenceEnabled: () => false },
  "devtools/client/shared/telemetry": class Telemetry {
    static sanitizeEventExtras(extras) {
      return extras;
    }
    constructor() {
      return new Proxy({ sessionId: "1" }, { get: (target, key) => target[key] ?? noop });
    }
  },
  "devtools/shared/platform/clipboard": {
    copyString: (text) => navigator.clipboard.writeText(text),
    getText: () => "",
  },
});

builtin["devtools/shared/system"] = {
  getSystemInfo: () => ({ platformversion: version, timeoutMultiplier: 1 }),
};
