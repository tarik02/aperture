# @aperture-browser/session-gpuix

The picture, sound and input of one Aperture session in a [gpuix](https://github.com/remorses/gpuix) desktop window. No web view. The package is private and used from this workspace.

## Run the example

Install with `pnpm install --frozen-lockfile` at the root. In `packages/session-gpuix`, build once and again after changing the Rust code:

```sh
CARGO_BUILD_JOBS=6 pnpm build:native
```

This needs Rust (edition 2024), a C++ toolchain and the host libraries for [LiveKit's libwebrtc](https://crates.io/crates/libwebrtc). Its build downloads a prebuilt WebRTC library. On Linux use Clang, lld and the development libraries for X11, Wayland and audio. Run under a graphical session with a working GPU driver. Tried on Apple Silicon and x86-64 Linux (glibc), not Windows.

```sh
bun example/app.tsx "$SESSION_LINK"
```

Use a session link with `?token=…`. To keep the link out of process arguments, omit it, enter it in the window and press Enter. `SIZE=1280x800` sets the initial size in points. On macOS `bun example/mac-app.ts` builds and ad-hoc signs `example/dist/Aperture gpuix.app`, with Bun and both native addons inside. It is for local use, not notarized for distribution.

## Use in a window

```tsx
import { connect } from "@aperture-browser/session-client";
import { gpuixPlatform, SessionPicture } from "@aperture-browser/session-gpuix";
import { render } from "@gpuix/react";

const session = connect({ url, token, platform: gpuixPlatform });
render(<SessionPicture session={session} style={{ width: "100%", height: "100%" }} />, {
  title: "Aperture",
  width: 1280,
  height: 800,
});
```

The caller owns the session. Call `session.close()` when done. For a session kept open but hidden, use `session.rest()` and `session.wake()`. Unmounting just the picture does not close the connection or silence its sound. `gpuixPlatform` includes the system clipboard: to opt out use `{ ...gpuixPlatform, clipboard: undefined }`. See [session-client](../session-client/README.md) for permissions and `setBackground`.

The view fits the tab when free by default. `fits={false}` skips that request. gpuix 0.11 has no screen scale getter: a subpixel layout probe estimates the scale from rounded bounds, and the view uses even dimensions. This targets 1× to 2× and does not guarantee exact pixel alignment at fractional scales. The view handles left, middle and right buttons, wheel, key events and dropped files. It cannot infer physical key locations, IME composition or buttons the renderer does not report. Reserve shortcuts in the app menu only if the page should not get them.

The Node-API addon receives WebRTC video, plays incoming audio and sends data channels. A worker converts the newest frame to BGRA. `SessionPicture` calls `setImagePixels` synchronously on the image, without React updates per frame. `onFrame` reports dimensions and age in ms at read time, **not** presentation time. Do not retain native pixel memory. No custom build of gpuix is needed. A Bun compiler plugin in the Mac example makes gpuix's own addon visible to the bundler; keep both addons when packaging an app.
