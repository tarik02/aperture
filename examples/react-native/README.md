# A session in React Native

One screen, [`app.tsx`](../../packages/session-react-native/example/app.tsx), in two hosts: `phone/` for Android and iPhones, with Expo's libraries and local builds, and `gpui/` for desktops, drawn by `react-native-gpui`. Each has packages of its own, as they are of different versions of React Native.

It asks for a link to a session, which a [ticket](../../docs/using.md#embedding-a-session) has as its `url`, or `aperture run` says. The example takes `http://` too, as that is what `aperture run` has; an app for others would not.

Put the screen into both hosts first, from the root of the repository:

```sh
pnpm install
pnpm --filter @aperture-browser/session-react-native example
```

**Android**, with its SDK and Java installed:

```sh
cd examples/react-native/phone
pnpm install
pnpm android
```

**Desktops**, with Rust, CMake and Ninja installed, and on Linux [clang 21](../../packages/gpui-webrtc) too:

```sh
cd examples/react-native/gpui
pnpm install
pnpm desktop
```
