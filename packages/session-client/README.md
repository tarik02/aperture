# @aperture-browser/session-client

A framework-free client for one [Aperture](https://github.com/tarik02/aperture) session, in a browser or without one: the live protocol, the session's picture and sound, input, and its HTTP routes. For a ready-made workbench use `@aperture-browser/session-react` or `@aperture-browser/session-element`.

```sh
npm install @aperture-browser/session-client@beta effect
```

While Aperture is in beta its packages are under the dist-tag `beta`; a package has the version of the server it speaks to.

```ts
import { connect } from "@aperture-browser/session-client";

// `url` is the session's base; `token` a ticket from the control plane.
const session = connect({ url: "https://aperture.example.com/n/<node>/sessions/<id>", token: ticket });

const detach = session.attach({
  video: document.querySelector("video")!,
  canvas: document.querySelector("canvas")!,
  keys: document.querySelector("textarea")!,
  stage: document.querySelector<HTMLElement>("#stage")!,
});

session.subscribe(() => {
  const { targets, selected } = session.getSnapshot();
  console.log(targets.map((target) => target.title), selected);
});
session.go({ url: "https://example.com" });

// Later:
detach();
session.close();
```

`getSnapshot` and `subscribe` are a store, as `useSyncExternalStore` takes one. What is sent over the session socket is not answered: its effect shows in the snapshot. The session's HTTP routes (`recordings`, `pace`, `screenshots`, `upload`, `storageState`) return promises that reject with `SessionError`.

`@aperture-browser/session-client/effect` has the same client as an Effect service, with the generated protocol messages.

## Without a web page

Anything that runs JavaScript and has WebRTC can show a session. `platform` stands in for the browser, and nothing is attached: the picture is shown by whoever connects, and input is told.

```ts
const session = connect({
  url,
  token,
  platform: { RTCPeerConnection, MediaStream, clipboard, phone: false },
});

session.onVideo((stream) => show(stream));
// Places are on this screen, from the origin that `picture` is told from.
session.setView({ stage: { width: 800, height: 600 }, scale: 2, picture: { x: 0, y: 75, width: 800, height: 450 } });
session.setViewport("fit", { whenFree: true });

session.input.button({ x: 40, y: 120 }, "left", true);
session.input.button({ x: 40, y: 120 }, "left", false);
session.input.text("привіт");
session.input.press("Enter");
```

Where there is no global `WebSocket`, `platform` takes one too. Video and sound come over WebRTC alone there. `onVideo` gives the video; the sound is played by the `RTCPeerConnection` given, as native libraries do, and is muted by disabling its track. Where no picture comes, `getSnapshot().picture.failure` says why.

`keepConnected({ admit, platform })` keeps a session connected: it asks `admit` for a new ticket for every connection, and comes back to the tab that was watched.
