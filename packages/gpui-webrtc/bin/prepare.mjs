#!/usr/bin/env node
// Builds the library with WebRTC in it, which the app loads as it runs. It is built apart
// from the app, once, and again only after an update of this package.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NAMES = {
  darwin: "libaperture_webrtc.dylib",
  linux: "libaperture_webrtc.so",
  win32: "aperture_webrtc.dll",
};

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const name = NAMES[process.platform];
if (name === undefined) {
  throw new Error(`There is no WebRTC for ${process.platform}`);
}

// Where its own settings of Cargo are, and apart from whatever the app builds into.
const crate = path.join(root, "webrtc");
const target = path.join(crate, "target");
execFileSync("cargo", ["build", "--release", "--locked", "--target-dir", target], {
  cwd: crate,
  stdio: "inherit",
});

const folder = path.join(root, "desktop/lib");
mkdirSync(folder, { recursive: true });
copyFileSync(path.join(target, "release", name), path.join(folder, name));
console.log(`Made ${path.join(folder, name)}`);
