# @aperture-browser/session-react-native

React Native components for watching and controlling one [Aperture](https://github.com/tarik02/aperture) session: the workbench with its tab strip, toolbar and menus, or the picture alone. On iPhones, Android, and on desktops that [`react-native-gpui`](https://github.com/streetwriters/react-native-gpui) draws.

```sh
npm install @aperture-browser/session-react-native@beta effect
npm install react-native-webrtc             # phones
npm install @aperture-browser/gpui-webrtc@beta   # desktops
```

While Aperture is in beta its packages are under the dist-tag `beta`; a package has the version of the server it speaks to.

```tsx
import * as webrtc from "react-native-webrtc"; // or "@aperture-browser/gpui-webrtc"
import Clipboard from "@react-native-clipboard/clipboard";
import { ApertureSession, nativePlatform } from "@aperture-browser/session-react-native";

// Once, outside of components.
const platform = nativePlatform({ webrtc, clipboard: Clipboard });

// `admit` asks your backend for a ticket: `url` is the session's base, `token` the ticket.
export function Browser({ admit }: { admit: () => Promise<{ url: string; token: string }> }) {
  return <ApertureSession platform={platform} admit={admit} name="Ada" />;
}
```

Beside text, `clipboard` may have calls for marked-up text and pictures. `files` is what the app does with files, and each part of it may be left out:

- `pick` has files picked for the session, such as by `expo-document-picker`. Without it there is no button to upload.
- `save` takes a file out of the session: it is given a `name` and a `url`, fetches the file and has the person keep or share it, such as by `expo-file-system` and `expo-sharing`. The `url` lets whoever has it at the file, so hand on the file and not the address. Without `save` the files are only listed.

`player` plays recordings: `useVideoPlayer` and `VideoView` of `expo-video`, or what does the same. It is given the same kind of `url`. Without one the gallery lists the recordings, says that they cannot be played, and saves them.

[The example for phones](../../examples/react-native/phone/index.js) gives all of it by Expo's libraries. For files the ticket has to give `uploads` and `downloads`. On desktops files are also dropped onto the page and onto the files panel, for which the app does nothing.

The picture and the sound come over WebRTC and are decoded and shown by the native library; no frame passes through JavaScript. The package brings no native module of its own.

## In an app

It takes the room it is given and is laid out by that, not by the screen: rows of tabs and tools above the page, fewer buttons where it is narrow, and on a phone the page with a bar at its foot. Menus, sheets and notices stay within its bounds, and several of them in one app do not disturb each other.

- `insets` are what `useSafeAreaInsets` of `react-native-safe-area-context` tells: the workbench is drawn up to the edges of the screen and keeps clear of what the system has there.
- `theme` is `light`, `dark` or `system`. `tokens` changes any of the colors, how round things are, and the fonts:

  ```tsx
  <ApertureSession tokens={{ dark: { primary: "#7c9cff" }, radius: 6, fonts: { sans: "Inter" } }} … />
  ```

- **On desktops** an app's menu has its keys before any view. `shortcuts` of `nativePlatform`, which `Shortcut` of `@react-native-gpui/core/desktop` is, gives the page the keys of the Edit menu while it has the keyboard: without it nothing is copied from the page by Command or Ctrl with C. The menu's Close has W, which closes a tab in the workbench: [the example for desktops](../../examples/react-native/gpui/index.js) gives it other keys.

- `features` turns parts of it off, such as `{ tabs: false, recordings: false }`.

## Its parts

The workbench is that of [`session-react`](../session-react): the same slots, and the same ids of what is in them. `contributions` adds to the slots, replaces what is in them and leaves things out.

```tsx
import { MenuItem, useWatchedTarget } from "@aperture-browser/session-react-native";

function ShareItem() {
  const watched = useWatchedTarget();
  return <MenuItem icon="externalLink" title="Share" onPress={watched && (() => share(watched.url))} />;
}

<ApertureSession contributions={[{ id: "app.share", slot: "menu.browser", group: "tab", component: ShareItem }]} … />;
```

A contribution is made of what the workbench is made of: `MenuItem`, `MenuSub`, `MenuCheckboxItem` and `MenuRadioGroup`, `MenuButton`, `ContextMenu`, `HoverCard`, `Tooltip`, `Popover`, `Sheet`, `Button`, `Checkbox`, `Icon` and `Text`, with `useTheme` for its colors and `useNotices` to tell something. On a phone the same menus are sheets, whose submenus are pages.

What only shows on the page, such as a watermark in the slot `viewport`, goes into a `PictureMark`. It is laid beneath what takes the page's input: a view over that takes the right click and the wheel from the page on desktops, also with `pointerEvents="none"`. `SessionPicture` has `marks` for the same.

```tsx
const Watermark = () => (
  <PictureMark>
    <Text>Draft</Text>
  </PictureMark>
);
```

For another arrangement give `children`, of `WorkbenchTitlebar`, `BrowserTabStrip`, `WorkbenchToolbar`, `BrowserViewport`, `PageMenu`, `FilesView`, `KeptGallery` and the others. `SessionWorkbench` below a `SessionProvider` is the workbench of a session that you connect yourself, within an `ApertureUIRoot` for its theme.

**For a look of your own** take the picture alone:

- `useKeptSession({ platform, admit })` keeps a session connected: it connects again with a new ticket, at the tab that was watched, and lets go while a phone has the app in the background.
- `useSnapshotOf(session)` has the tabs, who is there, and what the page asks for. `session` is that of [`session-client`](../session-client).
- `<SessionPicture session platform />` is the picture with its input: fingers and the keyboard of a phone, the pointer, the wheel and the keys of a desktop. Its `ref` has `focus`, which brings up a phone's keyboard for a page that has no field.

## What it does not do yet

- There are no DevTools, and the tabs have no list on the side.
- On desktops recordings are listed, edited again and saved, and not played: `react-native-gpui` has no player yet that could be the `player`.
- The session's files are not dragged from the panel onto the page.
- What is chosen in the menus, such as the fitting, is kept for as long as the app runs, unless `nativePlatform` is given a `storage`, as `AsyncStorage` is one.
- A file is read whole before it is sent.
- Without UDP to the session's node there is no picture. The workbench says so; `snapshot.picture.failure` has why, and `session.setPicture({ way: "video" })` tries again.

[`examples/react-native`](../../examples/react-native) is an app for both kinds of systems.
