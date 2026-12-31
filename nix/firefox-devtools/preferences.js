Object.assign(defaults, {
  "devtools.toolsidebar-width.inspector": 720,
  "devtools.toolsidebar-width.inspector.splitsidebar": 330,
  "devtools.source-map.client-service.enabled": false,
  "devtools.webconsole.input.eagerEvaluation": false,
});
const overrides = new Map();
const observers = new Map();

function notify(name) {
  for (const [prefix, listeners] of observers) {
    if (!name.startsWith(prefix)) continue;
    for (const fn of listeners) {
      if (typeof fn === "function") fn(prefs, "nsPref:changed", name);
      else fn.observe(prefs, "nsPref:changed", name);
    }
  }
}

function branch(root = "", useDefaults = false) {
  function value(name) {
    const key = root + name;
    if (!useDefaults && overrides.has(key)) return overrides.get(key);
    if (Object.hasOwn(defaults, key)) return defaults[key];
  }
  const prefs = {
    getBranch: (name) => branch(root + (name ?? "")),
    getDefaultBranch: (name = "") => branch(root + (name ?? ""), true),
    getChildList(name) {
      const keys = new Set([...Object.keys(defaults), ...overrides.keys()]);
      return [...keys]
        .filter((key) => key.startsWith(root + name))
        .map((key) => key.slice(root.length));
    },
    prefHasUserValue: (name) => overrides.has(root + name),
    getPrefType: (name) => ({ string: 32, number: 64, boolean: 128 })[typeof value(name)] ?? 0,
    clearUserPref(name) {
      if (overrides.delete(root + name)) notify(root + name);
    },
    addObserver(name, fn) {
      const key = root + name;
      if (!observers.has(key)) observers.set(key, new Set());
      observers.get(key).add(fn);
    },
    removeObserver(name, fn) {
      observers.get(root + name)?.delete(fn);
    },
  };
  const types = { Bool: false, Char: "", Int: 0, String: "", Float: 0 };
  for (const [type, fallback] of Object.entries(types)) {
    prefs[`get${type}Pref`] = (name, def = fallback) => {
      if (type === "String" && typeof def === "object") def = JSON.stringify(def);
      return value(name) ?? def;
    };
    prefs[`set${type}Pref`] = (name, next) => {
      const previous = value(name);
      overrides.set(root + name, next);
      if (previous !== next) notify(root + name);
    };
  }
  return prefs;
}
const prefs = branch();

const storage = new Map();
builtin["devtools/shared/async-storage"] = {
  async getItem(key) {
    return structuredClone(storage.get(key) ?? null);
  },
  async setItem(key, value) {
    storage.set(key, structuredClone(value));
  },
  async removeItem(key) {
    storage.delete(key);
  },
  async clear() {
    storage.clear();
  },
  async length() {
    return storage.size;
  },
  async key(index) {
    return [...storage.keys()][index] ?? null;
  },
};
