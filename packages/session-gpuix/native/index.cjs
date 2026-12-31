// In CommonJS and by whole names, as only so does Bun take the libraries into a program that it
// compiles; each in a `try`, as those of other systems are not there then. It is not the loader
// that napi writes: that one takes what NAPI_RS_NATIVE_LIBRARY_PATH names, by which an app gives
// gpuix an addon of its own.

const missing = (cause) =>
  new Error(`There is no addon for ${process.platform} on ${process.arch} here`, { cause });

const load = () => {
  switch (`${process.platform}-${process.arch}`) {
    case "darwin-arm64":
      try {
        return require("./session-gpuix.darwin-arm64.node");
      } catch (cause) {
        throw missing(cause);
      }
    case "linux-x64":
      try {
        return require("./session-gpuix.linux-x64-gnu.node");
      } catch (cause) {
        throw missing(cause);
      }
    case "win32-x64":
      try {
        return require("./session-gpuix.win32-x64-msvc.node");
      } catch (cause) {
        throw missing(cause);
      }
    default:
      throw missing();
  }
};

const addon = load();

exports.Peer = addon.Peer;
exports.readClipboard = addon.readClipboard;
exports.writeClipboard = addon.writeClipboard;
