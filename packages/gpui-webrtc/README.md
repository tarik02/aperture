# @aperture-browser/gpui-webrtc

WebRTC for React Native apps that [`react-native-gpui`](https://github.com/streetwriters/react-native-gpui) draws, on macOS, Windows and Linux. It receives video and sound and sends on data channels: the part of [`react-native-webrtc`](https://github.com/react-native-webrtc/react-native-webrtc)'s interface that watching needs, under the same names. It sends no camera, microphone or screen.

It is made of LiveKit's [`libwebrtc`](https://crates.io/crates/libwebrtc) crate, and needs no server of LiveKit's. On macOS a frame that the system's decoder left on the GPU is drawn from there; elsewhere frames are decoded on the processor and go through memory.

```sh
npm install @aperture-browser/gpui-webrtc@beta
npx gpui-webrtc-prepare
```

The second line builds a library of its own with WebRTC in it, before the app is first built, and again after an update of this package. The app loads it as it runs and is packaged with it. It is apart as `libwebrtc` brings a TLS of its own, and on Linux a standard library of C++, that do not go into one program with the renderer's.

It takes Rust, downloads 150 to 270 MB, and on Linux asks for `clang++` 21 or later on the path: Ubuntu 24.04 has 18, and [apt.llvm.org](https://apt.llvm.org) newer ones. Leave `CC` and `CXX` unset, as GCC builds the renderer. Windows is not tried.

Autolinking does the rest.

```tsx
import { RTCPeerConnection, RTCView } from "@aperture-browser/gpui-webrtc";

const connection = new RTCPeerConnection();
connection.addTransceiver("video", { direction: "recvonly" });
connection.addEventListener("track", ({ streams: [stream] }) => show(stream.toURL()));

// …
<RTCView streamURL={url} objectFit="contain" style={{ flex: 1 }} />;
```
