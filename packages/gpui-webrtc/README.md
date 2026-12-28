# @aperture-browser/gpui-webrtc

WebRTC for React Native apps that [`react-native-gpui`](https://github.com/streetwriters/react-native-gpui) draws, on macOS, Windows and Linux. It receives video and sound and sends on data channels: the part of [`react-native-webrtc`](https://github.com/react-native-webrtc/react-native-webrtc)'s interface that watching needs, under the same names. It sends no camera, microphone or screen.

It is made of LiveKit's [`libwebrtc`](https://crates.io/crates/libwebrtc) crate, and needs no server of LiveKit's. On macOS a frame that the system's decoder left on the GPU is drawn from there; elsewhere frames go through memory.

```sh
npm install @aperture-browser/gpui-webrtc@beta
```

Autolinking builds it. On macOS the app's `desktop/.cargo/config.toml` has to say this too, or the app ends as it starts:

```toml
[target.'cfg(target_os = "macos")']
rustflags = ["-C", "link-arg=-ObjC"]
```

On Linux it is compiled by clang 21 or later, as `libwebrtc` asks for; Ubuntu 24.04 has 18. Name a newer one from [apt.llvm.org](https://apt.llvm.org) by `CC=clang-21 CXX=clang++-21`.

```tsx
import { RTCPeerConnection, RTCView } from "@aperture-browser/gpui-webrtc";

const connection = new RTCPeerConnection();
connection.addTransceiver("video", { direction: "recvonly" });
connection.addEventListener("track", ({ streams: [stream] }) => show(stream.toURL()));

// …
<RTCView streamURL={url} objectFit="contain" style={{ flex: 1 }} />;
```
