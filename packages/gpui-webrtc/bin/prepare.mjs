#!/usr/bin/env node
// Gets libwebrtc and keeps its C symbols to itself.
//
// It has BoringSSL within, and the renderer's network has OpenSSL: both define hundreds of
// functions of the same names. On a Mac an app that has both takes either for the other, and
// on Linux it is not linked at all, though the library comes with most of them renamed there.
// Here everything of it that is not C++ or Objective-C is made local to it: `webrtc-sys`
// calls none of that.
//
// `LK_CUSTOM_WEBRTC` in the app's `.cargo/config.toml` names the folder this fills. On
// Windows the build fills it by itself, with the library as it is.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

/** The release that `webrtc-sys` 0.4.2 is made for, by the crate `libwebrtc` 0.5.2. */
const TAG = "webrtc-a6e4448";
const ARCHIVES = {
  "darwin-arm64": {
    name: "mac-arm64-release",
    sha256: "60a360bf5789ba95d3291b5f6686c4356cf64592f4bd41373ee59c6f45044546",
  },
  "darwin-x64": {
    name: "mac-x64-release",
    sha256: "201fcf2792e0a76bb8a33d3d64f455fbb1984b1da48dadb3ae812352966f229a",
  },
  "linux-arm64": {
    name: "linux-arm64-release",
    sha256: "a64d2f14e125e51ceb7a855527401df0d3fce21772c67e2aef95afff0caebdf3",
  },
  "linux-x64": {
    name: "linux-x64-release",
    sha256: "f132b5744dc5b3d0a4a5cf5e06b8331a0a71fc955e73901cacb9f0ca027031fa",
  },
};

const run = (program, ...args) => execFileSync(program, args, { stdio: "inherit" });

/** Makes one object of a library, in which only names of C++ and of Objective-C are seen. */
const HIDE = {
  darwin: (library, whole) => {
    const kept = ["__Z*", "___Z*", "_OBJC_CLASS_$_*", "_OBJC_METACLASS_$_*", "_OBJC_IVAR_$_*"];
    run(
      "xcrun",
      "clang",
      "-r",
      "-nostdlib",
      "-target",
      `${process.arch === "x64" ? "x86_64" : "arm64"}-apple-macos13.0`,
      `-Wl,-force_load,${library}`,
      ...kept.map((symbol) => `-Wl,-exported_symbol,${symbol}`),
      "-o",
      whole,
    );
    rmSync(library);
    run("xcrun", "libtool", "-static", "-o", library, whole);
  },
  linux: (library, whole) => {
    // The last two are in groups that the linker takes one of from all objects of an app.
    const kept = ["_Z*", "DW.ref.*", "__clang_call_terminate"];
    // Three programs of its build are in the library too, each with a `main`.
    run("ld", "-r", "-z", "muldefs", "--whole-archive", library, "-o", whole);
    run("objcopy", "--wildcard", ...kept.map((symbol) => `--keep-global-symbol=${symbol}`), whole);
    rmSync(library);
    run("ar", "rcs", library, whole);
  },
};

const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../desktop/libwebrtc");

const prepare = async () => {
  const system = `${process.platform}-${process.arch}`;
  const archive = ARCHIVES[system];
  if (archive === undefined) {
    throw new Error(`There is no libwebrtc for ${system}`);
  }
  const making = `${folder}.making`;
  rmSync(making, { recursive: true, force: true });
  mkdirSync(making, { recursive: true });

  const url = `https://github.com/livekit/rust-sdks/releases/download/${TAG}/webrtc-${archive.name}.zip`;
  console.log(`Downloading ${url}`);
  const answer = await fetch(url);
  if (!answer.ok || answer.body === null) {
    throw new Error(`${url}: ${answer.status}`);
  }
  const zip = path.join(making, "webrtc.zip");
  const digest = createHash("sha256");
  const digesting = new Transform({
    transform: (chunk, _encoding, done) => {
      digest.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(answer.body), digesting, createWriteStream(zip));
  const sha256 = digest.digest("hex");
  if (sha256 !== archive.sha256) {
    throw new Error(`${url} is not the file it was: its SHA-256 is ${sha256}`);
  }
  execFileSync("unzip", ["-q", zip, "-d", making]);

  const whole = path.join(making, "webrtc.o");
  HIDE[process.platform](path.join(making, archive.name, "lib/libwebrtc.a"), whole);

  renameSync(path.join(making, archive.name), folder);
  rmSync(making, { recursive: true });
};

if (HIDE[process.platform] === undefined) {
  console.log(`Nothing to prepare on ${process.platform}`);
} else if (existsSync(folder)) {
  console.log(`${folder} is there already`);
} else {
  await prepare();
}
