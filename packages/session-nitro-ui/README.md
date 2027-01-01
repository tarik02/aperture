# @aperture-browser/session-nitro-ui

A private NitroUI module for [session-client](../session-client/README.md).
See [the example](../../examples/nitro-ui/README.md) for a runnable app.

```tsx
import type { Admission } from "@aperture-browser/session-client";
import { nitroPlatform, SessionPicture, useKeptSession } from "@aperture-browser/session-nitro-ui";

const platform = nitroPlatform();

function Picture({ admit }: { admit: () => Promise<Admission> }) {
  const { session } = useKeptSession({ platform, admit });
  return session === undefined ? null : <SessionPicture session={session} />;
}
```

Mount one `Picture` per session, keyed by its ID. `admit` gets a fresh ticket
when connecting. The hook closes on unmount, pauses in the background and
reconnects on return, unless the session ended. `useSnapshotOf(session)` gives
the state to the rest of the app. A caller that owns the connection can pass
`platform` to `connect` or `keepConnected` instead.

`SessionPicture` takes the space its parent gives it. The parent should account
for safe areas and keyboard insets as in [Shown](../../examples/nitro-ui/src/Shown.tsx).
It fits the tab when allowed unless `fits={false}`. A tap and the page's
`typing` state bring up the keyboard. Its ref also offers `showKeyboard()`.
Use `marks` for overlays behind the input surface and children for controls
above it. Pass a clipboard to `nitroPlatform({ clipboard })` to enable paste.

## Native build

Use the versions in the `nitro-ui` catalog. The app needs `nitro-networking`
and a single React matching the renderer. `nitro-ui prepare` discovers the
module and generates the bindings; run it before opening the Xcode project.
For indirect input enable `UIApplicationSupportsIndirectInputEvents` on iOS.
On Android use `adjustResize` and request `android.permission.INTERNET`.

SwiftPM and Gradle bring in LiveKit's prefixed WebRTC. The peer receives only;
the video view renders native frames without passing them through Hermes.
Sound plays natively; use `session.setMuted` for a tab. On iOS review ownership
of the app's audio session if the app also records. No camera or microphone
permission is needed for this view.

The platform supplies a binary socket and the WebRTC subset used by the client,
not browser globals. File picking, a `File` implementation, clipboard access
and secure random numbers are not part of this module. Hermes here has no
`XMLHttpRequest` for resumable uploads. The hidden input holds a short local
edit history, not the page's selection or its input type.
