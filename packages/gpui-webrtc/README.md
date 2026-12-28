# @aperture-browser/gpui-webrtc

WebRTC for React Native apps that [`react-native-gpui`](https://github.com/streetwriters/react-native-gpui) draws, on macOS, Windows and Linux. It receives video and sound and sends on data channels: the part of [`react-native-webrtc`](https://github.com/react-native-webrtc/react-native-webrtc)'s interface that watching needs, under the same names. It sends no camera, microphone or screen.

It is made of LiveKit's [`libwebrtc`](https://crates.io/crates/libwebrtc) crate, and needs no server of LiveKit's. On macOS a frame that the system's decoder left on the GPU is drawn from there; elsewhere frames go through memory.

```sh
npm install @aperture-browser/gpui-webrtc@beta
```

Autolinking builds it, after two things of the app:

1. **Prepare the library** before the first build, and again after an update of this package. It downloads 150 to 270 MB.

   ```sh
   rustup component add llvm-tools   # on macOS
   npx gpui-webrtc-prepare
   ```

   `libwebrtc` brings BoringSSL, and the renderer has OpenSSL, with functions of the same names. This hides those of `libwebrtc`: without it an app on Linux is not linked, and one on macOS may take one for the other as it connects by TLS.
2. **Say so in `.cargo/config.toml`** beside the app's `package.json`, where the renderer's tools run Cargo; one in `desktop/` is not read:

   ```toml
   [env]
   LK_CUSTOM_WEBRTC = { value = "node_modules/@aperture-browser/gpui-webrtc/desktop/libwebrtc", relative = true }

   # As the library asks for, which has categories of Objective-C.
   [target.'cfg(target_os = "macos")']
   rustflags = ["-C", "link-arg=-ObjC"]
   ```

On Linux `libwebrtc` is compiled by the `clang++` there is on the path, and takes 21 or later; Ubuntu 24.04 has 18, and [apt.llvm.org](https://apt.llvm.org) newer ones. Leave `CC` and `CXX` unset: they are the renderer's too, which GCC builds and clang 21 does not.

Windows is not tried.

```tsx
import { RTCPeerConnection, RTCView } from "@aperture-browser/gpui-webrtc";

const connection = new RTCPeerConnection();
connection.addTransceiver("video", { direction: "recvonly" });
connection.addEventListener("track", ({ streams: [stream] }) => show(stream.toURL()));

// …
<RTCView streamURL={url} objectFit="contain" style={{ flex: 1 }} />;
```
