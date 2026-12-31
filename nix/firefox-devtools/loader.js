const $assetRoot = new URL(".", location.href).href;
const modules = new Map();
const builtin = Object.create(null);
const realms = new Map();

function req(id, from = "devtools/index.js") {
  if (id.startsWith("raw!")) {
    const path = id.slice(4).replace(/^resource:\/\//, "");
    if (!Object.hasOwn(raw, path)) throw Error(`Missing resource: ${path}`);
    return raw[path];
  }
  const path = id.startsWith(".") ? new URL(id, `resource://${from}`).href : id;
  const name = path.replace(/^resource:\/\//, "");
  const alias = name.replace(/\.js$/, "");
  if (name in builtin) return builtin[name];
  if (alias in builtin) return builtin[alias];
  const key = [name, `${name}.js`, `${alias}.mjs`, `${name}/index.js`].find((key) =>
    Object.hasOwn(factories, key),
  );
  if (!key) throw Error(`Missing ${name} required by ${from}`);
  if (modules.has(key)) return modules.get(key).exports;

  const module = { exports: {}, id: key, uri: `resource://${key}` };
  modules.set(key, module);
  const scope = Object.assign(Object.create(null), {
    $assetRoot,
    module,
    exports: module.exports,
    require: (id) => req(id, key),
    __dirname: key.slice(0, key.lastIndexOf("/")),
    __filename: key,
  });
  for (const [prefix, window] of realms) {
    if (key.startsWith(prefix)) {
      Object.assign(scope, {
        window,
        document: window.document,
        HTMLElement: window.HTMLElement,
        globalThis: window,
        self: window,
      });
      Object.defineProperty(scope, "L10N", { configurable: true, get: () => window.L10N });
    }
  }
  try {
    factories[key](scope);
    return module.exports;
  } catch (error) {
    modules.delete(key);
    throw error;
  }
}

globalThis.require = req;
