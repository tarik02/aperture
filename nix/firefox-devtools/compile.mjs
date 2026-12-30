/* oxlint-disable import/no-nodejs-modules -- Nix build step, not browser code. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { json } from "node:stream/consumers";

const load = createRequire(import.meta.url);
const ts = load(
  process.env.NODE_PATH ? path.join(process.env.NODE_PATH, "typescript") : "typescript",
);

const output = process.argv[2];
const { sources, raw, prefs, version } = await json(process.stdin);
const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

function defaults() {
  const values = {};
  for (const text of [...prefs, sources["devtools/client/debugger/src/utils/prefs.js"]]) {
    const declarations =
      /^\s*pref\("(devtools\.[^"]+)",\s*("(?:[^"\\]|\\.)*"|'[^']*'|true|false|-?\d+)\s*\);/gm;
    for (const [, name, literal] of text.matchAll(declarations)) {
      values[name] ??= literal.startsWith("'") ? literal.slice(1, -1) : JSON.parse(literal);
    }
  }
  return values;
}

function commonJS(name, source) {
  if (name.endsWith(".json")) {
    return `module.exports = JSON.parse(${JSON.stringify(source)});`;
  }
  if (!name.endsWith(".mjs")) return source;
  const { outputText } = ts.transpileModule(
    source.replace(/^import \{ require \} from .*;/gm, ""),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ESNext,
        esModuleInterop: true,
      },
    },
  );
  if (/\/vendor\/react(-dom|-prop-types)?\.mjs$/.test(name)) {
    return outputText + "\nmodule.exports = exports.default;";
  }
  return outputText;
}

function assets(source) {
  return (
    source
      // Mouse events don't bubble from the toolbox iframe to the workbench.
      .replaceAll("this.dragTarget.documentGlobal.top", "this.dragTarget.documentGlobal")
      .replaceAll(".toolboxDoc.defaultView.top", ".toolboxDoc.defaultView")
      .replaceAll("this.doc.defaultView.top", "this.doc.defaultView.windowRoot")
      .replaceAll("content/inspector/index.xhtml", "content/inspector/index.html")
      .replaceAll("resource://devtools-shared-images/", "chrome://devtools/skin/images/")
      .replaceAll("chrome://global/skin/icons/", "chrome://devtools/skin/images/")
      .replace(/(["'])chrome:\/\/devtools\/([^"'\n]*)\1/g, '($assetRoot + "$2")')
      .replaceAll("`chrome://devtools/", "`${$assetRoot}")
  );
}

function bundle(file, modules, scripts, setup) {
  const factories = [];
  for (const [name, text] of modules) {
    if (!/^[\w./-]+$/.test(name) || name.includes(".."))
      throw Error(`Invalid module name: ${name}`);
    const body = assets(commonJS(name, text));
    // Gecko modules install lazy bindings on their private global via `this`.
    factories.push(`${JSON.stringify(name)}(scope) {
      with (scope) {
        return (function () {\n${body}\n}).call(scope, require, module, exports);
      }
    }`);
  }
  const filename = path.join(output, file);
  const input = `(() => {
    const factories = {${factories.join(",\n")}};
    const { raw, version, defaults } = ${JSON.stringify(setup)};
    ${["loader.js", ...scripts].map(read).join("\n")}
  })();\n`;
  execFileSync(process.execPath, ["--input-type=commonjs", "--check"], { input });
  fs.writeFileSync(filename, input);
}

const worker = "devtools/client/shared/source-map-loader/worker.js";
const search = "devtools/client/netmonitor/src/workers/search/";
const modules = Object.entries(sources).filter(([name]) => {
  if (
    name === worker ||
    name === search + "worker.js" ||
    name === search + "search.js" ||
    name === "devtools/shared/indexed-db.js" ||
    name === "devtools/shared/async-storage.js"
  ) {
    return false;
  }
  if (/^devtools\/client\/(aboutdebugging|performance-new|debugger\/dist|jsonview)\//.test(name))
    return false;
  return !/^devtools\/shared\/(heapsnapshot|performance-new|loader|test-helpers)\//.test(name);
});
const scripts = ["preferences.js", "services.js", "inspector.js", "windows.js"];
bundle("toolbox.js", modules, scripts, { raw, version, defaults: defaults() });

sources[worker] = sources[worker].replace(
  'importScripts("resource://gre/modules/workers/require.js");',
  "",
);
const workerModules = Object.entries(sources).filter(([name]) =>
  /^devtools\/client\/shared\/(source-map-loader\/|vendor\/(md5\.js|source-map\/)|worker-utils\.js)/.test(
    name,
  ),
);
bundle("maps.js", workerModules, ["worker.js"], { raw: {} });

const networkSearch = sources[search + "worker.js"].replace(/importScripts\([^)]+\);/, () =>
  [sources[search + "search.js"], sources["devtools/client/shared/worker-utils.js"]].join("\n"),
);
fs.writeFileSync(path.join(output, "network-search.js"), networkSearch);
