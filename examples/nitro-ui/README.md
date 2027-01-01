# A session in NitroUI

This app shows one Aperture session, with sound and input. It has no workbench.

From the repository root, `pnpm install --frozen-lockfile` (pnpm 11.29.1). Use a
recent Node and allow Bun to install. Have one of:

- A Mac with Xcode (tested with 27.3), the iOS SDK and a booted simulator. Find its
  UDID with `xcrun simctl list devices booted`.
- JDK 17, Android SDK 36 with NDK 29.0.14206865 and `adb` on PATH. Find the
  serial of a connected device or emulator with `adb devices`.

For a **disposable test session**, put the URL from a ticket in `SESSION_LINK`
(including `?token=…`). It must be reachable **from the device**: on the Android
emulator `10.0.2.2` reaches the host. The address the runner advertises for
WebRTC has to be reachable by UDP too. Use HTTPS on a real network.

```sh
SESSION_LINK="$ticket_url" pnpm -C examples/nitro-ui show-session ios "$simulator_udid"
# or
SESSION_LINK="$ticket_url" pnpm -C examples/nitro-ui show-session android emulator-5554
```

This builds and installs Release (no development server), then opens a link in
the app. Confirm if the simulator asks. Add `--installed` to skip the build and
install. The link can appear in process arguments or device logs, and the URL
scheme isn't exclusive to this app. Don't use production credentials. The
Android example allows cleartext traffic for local tests and uses a debug key
for Release too.

## On your iPhone or iPad

Run `pnpm -C examples/nitro-ui native` first. Open `examples/nitro-ui/ios/NitroUI.xcodeproj`
in Xcode, choose your team under Signing & Capabilities (change the bundle ID
if needed), select your paired device in Developer Mode and set Run to Release
in the NitroUI scheme. Run, paste a fresh session URL in the field and tap Open.
Allow local networking if prompted. The example reuses this ticket on resume;
an app with a backend should renew it instead.

Try a moving page with sound, a two-finger pinch and a field at the bottom of
the page. Turn the phone with the keyboard up, then switch away and back. Check
hardware decode, frame time, battery use, speaker and headphone routing on the
device: neither the simulator nor the Android emulator measures those reliably.
