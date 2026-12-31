# @aperture-browser/session-react-native

React Native components for watching and controlling one [Aperture](https://github.com/tarik02/aperture) session: its picture and input, or a small browser around them. On iPhones, Android, and on desktops that [`react-native-gpui`](https://github.com/streetwriters/react-native-gpui) draws.

```sh
npm install @aperture-browser/session-react-native@beta effect
npm install react-native-webrtc             # phones
npm install @aperture-browser/gpui-webrtc@beta   # desktops
```

While Aperture is in beta its packages are under the dist-tag `beta`; a package has the version of the server it speaks to.

```tsx
import * as webrtc from "react-native-webrtc"; // or "@aperture-browser/gpui-webrtc"
import Clipboard from "@react-native-clipboard/clipboard";
import { nativePlatform, SessionBrowser } from "@aperture-browser/session-react-native";

// Once, outside of components.
const platform = nativePlatform({ webrtc, clipboard: Clipboard });

// `admit` asks your backend for a ticket: `url` is the session's base, `token` the ticket.
export function Browser({ admit }: { admit: () => Promise<{ url: string; token: string }> }) {
  return <SessionBrowser platform={platform} admit={admit} name="Ada" />;
}
```

Beside text, `clipboard` may have calls for marked-up text and pictures, and `files` picks a file for a page that asks for one: [the example for phones](../../examples/react-native/phone/index.js) gives all of it by Expo's libraries. For files the ticket has to give `uploads` and `downloads`.

It is laid out by the room it has: as on a phone, with a bar at the foot and sheets for the tabs and the menu, or as in a window, with a row of tabs. Its colors follow the system's. Give it all of the screen, and the `insets` that `useSafeAreaInsets` of `react-native-safe-area-context` tells: it is drawn up to the edges and keeps clear of what the system has there.

The picture and the sound come over WebRTC and are decoded and shown by the native library; no frame passes through JavaScript.

**For a look of your own** put the parts together yourself, as `SessionBrowser` does:

- `useKeptSession({ platform, admit })` keeps a session connected: it connects again with a new ticket, at the tab that was watched, and lets go while a phone has the app in the background.
- `useSessionSnapshot(session)` has the tabs, who is there, and what the page asks for. `session` is that of [`session-client`](../session-client).
- `<SessionPicture session platform />` is the picture with its input: fingers and the keyboard of a phone, the pointer, the wheel and the keys of a desktop. Its `ref` has `focus`, which brings up a phone's keyboard for a page that has no field.

**What it does not do yet**

- A file for a page is read into memory before it is sent.
- Without UDP to the session's node there is no picture. `snapshot.picture.failure` says so, and `session.setPicture({ way: "video" })` tries again.

[`examples/react-native`](../../examples/react-native) is an app for both kinds of systems.
