// Not the loader that napi writes: that one takes the file NAPI_RS_NATIVE_LIBRARY_PATH names,
// by which an app gives gpuix an addon of its own.
import { createRequire } from "node:module";
import process from "node:process";

const require = createRequire(import.meta.url);

// Each by its whole name, for a bundler to find.
const load = () => {
  switch (`${process.platform}-${process.arch}`) {
    case "darwin-arm64":
      return require("./session-gpuix.darwin-arm64.node");
    case "linux-x64":
      return require("./session-gpuix.linux-x64-gnu.node");
    case "win32-x64":
      return require("./session-gpuix.win32-x64-msvc.node");
    default:
      throw new Error(`There is no WebRTC for ${process.platform} on ${process.arch}`);
  }
};

export const { Peer, readClipboard, writeClipboard } = load();
