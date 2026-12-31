# @aperture-browser/control-api

The API of an [Aperture](https://github.com/tarik02/aperture) control plane, as an [Effect](https://effect.website) `HttpApi`: every route, what goes over it and how it fails. The control plane serves from this definition, so a client made of it cannot disagree with the server.

```sh
npm install @aperture-browser/control-api@beta effect
```

While Aperture is in beta its packages are under the dist-tag `beta`; a package has the version of the server it speaks to.

```ts
import { ControlClient, Sessions, Snapshots } from "@aperture-browser/control-api/client";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

const program = Effect.gen(function* () {
  const session = yield* Sessions.create({ payload: { label: "from the API" } });
  const ticket = yield* Sessions.createTicket({ params: { id: session.id }, payload: {} });
  console.log(`watch it at ${ticket.url}`);

  // A list's operation pages through it: `pages` and `items` are streams, `all` takes it whole.
  yield* Snapshots.list.items({ query: { tag: "team=shop" } }).pipe(
    Stream.runForEach((snapshot) => Effect.log(snapshot.name)),
  );
});

const client = ControlClient.layer({
  baseUrl: "https://aperture.example.com",
  token: process.env["APERTURE_TOKEN"] ?? "",
}).pipe(Layer.provide(FetchHttpClient.layer));

Effect.runPromise(program.pipe(Effect.provide(client)));
```

`Sessions.create` takes an optional `engine` in the payload: `"chromium"` (default), `"firefox"` or `"webkit"` (WebKitGTK). Sessions and snapshots report their engine. Creating from a snapshot inherits its engine; asking for another engine, or replacing a snapshot with one from another engine, fails with `SnapshotEngineMismatch`. Only Chromium accepts `storageState` at creation; other engines return `StorageStateUnsupported`.

Each route is an operation of its own, grouped as the routes are (`Sessions`, `Snapshots`, `Workspaces`, `Accounts`, …). An operation is an `Effect` that needs a `ControlClient`, which `ControlClient.layer` makes of whatever `HttpClient` is provided. Its requests say `User-Agent: aperture-control-api/<version>`, after `userAgent` where that is given (`my-app/1.2.0`). A call fails with the errors its route names, each a class with a `_tag`: `SessionNotFound`, `Forbidden`, `NodeUnreachable` and the rest, from `@aperture-browser/control-api/errors`.

On the wire, what a route answers is in `data`, with `meta.next` beside a list's (the `cursor` of the page after it, or `null`), and a refusal is `{"error": {"code", "message", "details"}}`. The client takes that off: it gives the thing, a list's page as `{ data, meta }`, and the error as its class.

| Entry | What it has |
|---|---|
| `.` | `Api` and its groups, the schemas of what they exchange (`Session`, `Snapshot`, `Scope`, `Access`, …), the errors, and the envelope's schemas (`data`, `Page`, `failure`) |
| `./client` | `ControlClient` and the operations, grouped as the routes are |
| `./errors` | The errors alone |

The same routes are described for any other client at `<control plane>/api/control/openapi.json`. What is inside a session, its picture and input, is `@aperture-browser/session-client`.
