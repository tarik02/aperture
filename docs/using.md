# Using Aperture

One origin serves everything. Below, `$APERTURE_URL` is that origin, such as `https://aperture.example.com`.

| What | Where |
|---|---|
| The console, for people | `$APERTURE_URL/` |
| MCP, for agents | `$APERTURE_URL/mcp` |
| The REST API | `$APERTURE_URL/api/control/*` |
| A session's own routes | `$APERTURE_URL<path>/*`, with `path` as the session says it |

This page is the short version. [`skills/aperture`](../skills/aperture/SKILL.md) is written for agents and has the workflows step by step: driving a page, keeping a signed-in profile, recording, moving files, handing a session to a person, routing its network.

## Choosing a browser

**New session** starts Chromium. For Firefox or WebKitGTK, open the arrow beside **New session** and choose the browser. The sliders beside each choice open the form to set a label, routing and tags before starting. Check the browser on the session card or in **Details**. An admin can see which browsers each node offers under **Nodes**.

- **CLI:** `aperture sessions new --engine firefox` on a control plane, or `aperture run --engine webkit` on this machine. `aperture sessions ls` includes the engine.
- **REST and MCP:** pass `"engine": "firefox"` in the body of `POST /api/control/sessions` or as an argument to `sessions.create`. The values are `chromium`, `firefox` and `webkit`. The last runs WebKitGTK on Linux, not Safari.

The browser stays with the profile. To reuse a signed-in profile, save a snapshot and start from it (`aperture sessions new --snapshot <id>`). Leave out the engine: the session inherits the snapshot's. A different engine is refused, and a snapshot can only be updated from a session of the same engine. Session and snapshot records include `engine`; older records without it mean Chromium.

**Firefox and WebKitGTK are experimental.** Use Chromium for sound, mobile emulation, raw CDP or importing and exporting storage state. The experimental browsers support page automation over MCP, but network inspection, drag and drop, dialogs and file pickers may differ from Chromium or be unavailable.

## DevTools

Click **DevTools** in the workbench's browser menu to open the inspector. While open, its menu moves to a toolbar button beside the browser menu: choose **Below**, **Right**, **Left** or **Close DevTools** there. Open state and dock position are kept per tab in this client; opening DevTools on one tab leaves other tabs and other clients unchanged. An open inspector stays connected in the background when switching tabs, preserving its console, Network log and selected panel. Closing the inspector or its browser tab disposes of it. **F12** (**Ctrl+Shift+I**, **⌘⌥I** on Mac) also toggles it. The inspector follows the selected tab, and the divider resizes it.

DevTools requires the session's `devtools` feature and session-wide `cdp:w` access. It can read and change the session, not just what a viewer sees. Share-link guests and single-tab viewers have no access. Standalone sessions enable it by default; `--feature -devtools` turns it off. The raw CDP endpoint remains a separate, Chromium-only `cdp` feature. Embedders can leave it out with `features={{ devtools: false }}` or `hide="devtools"` on `<aperture-session>`.

**Firefox** runs Mozilla’s Inspector, Console, Debugger and Network panels locally in the workbench, connected to the selected tab over the Firefox Remote Debugging Protocol. Up to four inspectors can be open per session. The panels themselves stay out of previews and recordings. Page changes, highlights and breakpoints affect everyone on the tab. MCP continues to use WebDriver BiDi on the same tab; pausing scripts can block automation until you resume. This is a subset of Firefox Developer Tools: source maps, browser-wide tools and settings that need privileged Firefox APIs are unavailable.

**WebKitGTK** opens the matching Web Inspector in your client. It does not create a tab in the session or appear in previews or recordings. MCP can inspect and drive the same tab while Web Inspector is open. Changes to the page, paused scripts and intercepted requests affect everyone using that tab. Only one Web Inspector can be open per tab: if it is already open elsewhere, close it there, then choose **Retry**. Different tabs can be inspected at the same time.

## Credentials

- **An API token** (`apc_…`) is an account's, and does what its scopes name. A person makes one in the console under **Account**, **API tokens**; an admin makes one for a service account under **Service accounts**. It is told once.
- **OAuth**, for MCP clients and [the Companion extension](#the-companion-extension): no token is copied anywhere. See below.
- **A ticket** is a signed pass into one session for about ten minutes, made from an API token. It is what a browser is given.

Scopes: `sessions:read`, `sessions:write`, `snapshots:read`, `snapshots:write`, `workspaces:read`, `workspaces:write`, `events:read`, `tokens:write`, `admin`. Writing includes reading. `sessions:read` sees sessions and watches them; everything else in a session, the browser tools included, takes `sessions:write`. A token can also be held to named workspaces, sessions and snapshots.

A session or a snapshot is reached by its owner, or by the members of its workspace, and by nobody else: an admin neither. An admin sees every workspace and its members; to reach what is in one, they join it first (in the console, **Join** on the **Workspaces** page, which lists the others under **All workspaces**). Removing an account deletes its own sessions and snapshots; what it made in workspaces stays theirs. This holds for a console session and for a token with the `admin` scope alike.

## Connecting an agent over MCP

Point the MCP client at `$APERTURE_URL/mcp`. It speaks MCP over HTTP.

- **With OAuth.** A client that supports it needs the URL alone: it finds the authorization server from the endpoint, registers itself, and sends a person to the console to approve the scopes it asks for, and, if they choose, the workspaces, sessions and snapshots it may reach. What was approved is listed in the console under **Account**, **Connections**, and is taken back there.
- **With an API token.** Send `Authorization: Bearer apc_…` with every request. This is the way for an agent that runs unattended; give it a service account's token with the scopes it needs.

The server lists its tools with their arguments: `sessions.create`, `sessions.list`, `sessions.suspend`, `sessions.promote`, `sessions.ticket`, `shares.create` and the rest for sessions, snapshots and workspaces. The browser tools (`navigate`, `snapshot`, `click`, …) act in the session named by their `session_id`. They are listed from the start, before any session runs, as the sessions of the control plane's own version have them; a session on a node of another version may have others, which `sessions.tools` lists and `sessions.call` calls by name. They need the `mcp` [feature](configuration.md#session-features) on the node.

The server also serves [`skills/aperture`](../skills/aperture/SKILL.md) itself, under the [Skills extension](https://modelcontextprotocol.io/extensions/skills/overview) (`io.modelcontextprotocol/skills`): a client that supports it lists the skill with `skills/list` and reads `skill://aperture/SKILL.md` and its references with `resources/read`, so an agent that has only the MCP connection has the workflows too. The server's instructions point at the skill for a client that does not. Every token is served the same skill, whatever its scopes; the tools decide what a token may do.

Secrets a page shows, such as API tokens, come back masked from the browser tools, and `download` saves one to a session file by the `sha` its mask shows; `reveal: true` returns a result unmasked: see [Secrets in what tools return](redaction.md).

### Live browser events

On MCP revision `2026-07-28`, `events/list` advertises `aperture.browser` under `io.modelcontextprotocol/events` (SEP-3415). It watches one running session, not the control plane's audit log. As for browser automation, use an account with `sessions:write` and access to the session, on a node with `mcp` enabled.

For example, send these params to `events/poll` or `events/stream` to follow changes of address in tab 2:

```json
{
  "name": "aperture.browser",
  "arguments": { "session_id": "<session id>", "tab": 2, "kind": "tab.navigated" }
}
```

Leave out `tab` for the whole session or `kind` for all changes. The kinds are `tab.opened`, `tab.closed`, `tab.navigated` (a change of URL, not a reload at the same address), `tab.title_changed`, `lease.acquired`, `lease.released` and `download.completed` (session-wide, with `tab: null`; omit the tab filter). A notice identifies the session, kind and tab, not a person, URL or title. Read the tab for its current state. The agent's own actions can produce notices too.

Start without a cursor, then check the current state: the first poll returns a cursor for future changes only. Pass it as `cursor` beside `arguments` to resume with the same filters. Poll accepts `maxEvents`; both methods accept `maxAgeMs`. The runner keeps the latest 512 notices across the session in memory. An unknown cursor, including one from before a restart, starts at the head with `truncated` set. On a gap, check the current state again. The runner pushes changes on the open MCP response. The control plane relays that stream without polling. A direct runner client uses the same event name and filters at `/mcp`, omitting `session_id`. Only the control plane delivers webhooks.

Watching for events does not wake the browser or keep it from suspending. Resume a suspended session explicitly, and open a new stream then. On a broken stream the control plane tries to resume from the last cursor after 250 ms, 1 s and 4 s. A revoked credential ends the feed instead.

With [webhooks configured](configuration.md), bearer clients can also use `events/subscribe` and `events/unsubscribe`. A callback must implement the extension's verification challenge and check delivery signatures. Subscriptions belong to the API token or OAuth grant: a refreshed access token for the same grant can renew or remove a subscription. Renew it before `refreshBefore`, which is an hour away at most.

Subscriptions are kept in the database. They outlast a restart of the control plane, and several control planes on one database share them. Events are sent in order, one at a time. One the callback does not take is tried 5 times in about 8 minutes. Then the subscription is suspended until it is renewed, which `deliveryStatus.active` tells, and goes on with that event. A callback that answers `410` or `413` is not sent that event again, and gets the next one. A message can arrive twice, as when a control plane stops while it sends one: tell them apart by `webhook-id`. A subscription waits while its session is suspended, and gets a `gap` once it is resumed or when more than 512 notices came meanwhile. When its credential is revoked it gets `terminated` in place of the next event.

## The REST API

```sh
api() { curl -fsS -H "Authorization: Bearer $APERTURE_TOKEN" -H 'Content-Type: application/json' "$@"; }

api "$APERTURE_URL/api/control/account"                      # what this token is for
SESSION=$(api -X POST "$APERTURE_URL/api/control/sessions" -d '{"label":"demo"}' | jq -r .data.id)
api "$APERTURE_URL/api/control/sessions/$SESSION" | jq '.data | {observedState, path}'
api -X DELETE "$APERTURE_URL/api/control/sessions/$SESSION"
```

`$APERTURE_URL/api/control/openapi.json` is the OpenAPI document: every route, body and error. Every answer is a JSON object: what was asked for is in `data`, with `meta.next` beside it for a list (the `cursor` of the page after it, or `null`), and a refusal is in `error`, such as `{"error": {"code": "SessionNotFound", "message": "Session not found", "details": {"id": "…"}}}`.

From TypeScript, [`@aperture-browser/control-api`](../packages/control-api) is the same API as a typed client.

A Chromium session can be created with what its browser is to start with: `storageState` in the body of `POST /sessions` is a [storage state](../skills/aperture/references/session.md#storage-state), with cookies, the storage of origins and the tabs to open. The request answers once the session's browser runs, with `observedState` `restoring`: the state is put in after, storage and cookies before any of its tabs is opened. The session is `running` once all of it is in. Ask for it until then, as a session takes no input, runs no browser tool and offers no DevTools while it is being restored; whoever opens it meanwhile sees its tabs arrive. One whose browser does not take the state is stopped and `failed`, with `failure` saying why.

A session whose `desiredState` is `running` and whose node has it at rest, as after the node lost what it ran, is started again by the control plane: a few seconds after it is first seen so, then at longer intervals. After three tries it is `failed`, with `failure` saying why, until it is resumed or suspended. One that was suspended for sitting idle is not: whoever reaches it resumes it.

A session is ready once its `observedState` is `running`. Its own routes (`/targets`, `/files`, `/cdp`, `/mcp` and the rest) are below `$APERTURE_URL<path>`, and take the same API token; [`session.md`](../skills/aperture/references/session.md) lists them.

## The `aperture` command

`aperture` is a client of its own: one file for Linux, macOS and Windows, attached to every release as `aperture-<version>-<os>-<arch>` (`linux-amd64`, `linux-arm64`, `darwin-arm64`, `darwin-amd64`, `windows-amd64.exe`), with `SHA256SUMS`.

```sh
aperture login "$APERTURE_URL"            # logs in in the browser, or takes --token / APERTURE_TOKEN
aperture sessions new --label demo        # says the new session's id
aperture sessions ls
aperture tunnel <session-id> --route localhost:3000
aperture upload <session-id> ./archive.zip
aperture sessions rm <session-id>
```

`login` opens the control plane's consent page in the browser and waits for it to send the browser back to a port on `127.0.0.1`. On a machine with no browser, open the address it prints on another and paste back the address the browser ends at. The token it gets runs out within the hour and is renewed by the commands that use it; logging in again gives the earlier one back. With `--token`, or a token piped to it, it keeps that API token instead. Either is kept with the address in the user's configuration directory (`~/.config/aperture/config.json` on Linux); `APERTURE_URL` and `APERTURE_TOKEN` are taken over what is kept. `new`, `rm`, `tunnel` and `upload` take a token with `sessions:write`.

**`aperture tunnel <session-id>`** attaches the session's local tunnel, and attaches it again when it drops: a session that moved to another node is found at its new `path`. What the session's rules route `via: local` is connected to from this machine. `--route MATCH[=TO]` puts such a rule before the session's own for as long as the tunnel runs, and takes it away on Ctrl-C: `--route localhost:3000`, or `--route app.test:80=localhost:3000`. The session needs the `tunnel` [feature](configuration.md#session-features).

- `aperture tunnel --url wss://…/tunnel --token …` attaches to a session's tunnel endpoint itself, such as that of `aperture-runner serve`. `--route` replaces such a session's routing, and empties it on Ctrl-C.
- `aperture tunnel listen 0.0.0.0:7000 --auth SECRET` is the other end of the other kind of tunnel: an operator's, which sessions dial as the upstream `ws+yamux+socks5://<host>:7000/` with `auth` `SECRET`.

**`aperture upload <session-id> <file>…`** puts one or more files into the session's uploads over [tus 1.0](https://tus.io/protocols/resumable-upload), in 64 MiB chunks (`--chunk-size` changes it), and prints `uploads/<name>` for each. Dropped requests are retried, and running the command again after an interruption resumes where it left off (`--no-resume` starts fresh; `--name` renames a single file). The session needs the `uploads` [feature](configuration.md#session-features).

- `aperture upload --url http://… --token … <file>…` uploads straight to a session's own address, such as the workbench URL `aperture run` prints (`?token=` in `--url` is read when `--token` is omitted).
- `aperture upload --url "<url>" <file>` takes the write link of `sessions.file_link` (`…/uploads/<name>?token=…`) as it is: the file goes to `uploads/<name>` in resumable chunks, with no login. The link keeps going on with the upload it started after it expires, for as long as chunks keep coming.

**`aperture run`** runs one session on this machine, with no control plane, and opens its workbench in the browser; `--no-open` says its address alone. Ctrl-C stops it.

- On Linux it downloads the release's runner, `aperture-runner-<version>-linux-<arch>.tar.zst`, into `~/.cache/aperture`, checks it against the release's `SHA256SUMS` and runs `aperture-runner serve`. The runner downloads the release's browser the same way when it first starts. Both are of the release `aperture` is of; `--runner-version <version>` takes another, and `nightly` the newest nightly. The machine needs what a node needs: unprivileged user namespaces, and overlayfs in them. Sessions draw on the CPU.
- By default on macOS and Windows, and with `--container`, it runs the [container image](install.md#container-image) of the release in podman, Docker or Apple's `container`, whichever is found first (`--runtime` names one), on a port of `127.0.0.1`.
- On Windows x64 and Apple Silicon, set `APERTURE_GPU_RELEASES` to a trusted private mirror to opt into the [experimental GPU VM](../tools/vm-gpu/CLI.md) with `--gpu`. The public releases do not yet include the runtime. `--vm DIR` selects a local kit. VM-specific options such as `--demo` with `--gpu` also require a VM and never fall back to a container.
- By default, or with an explicit container option such as `--container`, `--gpu` draws the session on this machine's GPU in the container image under podman or Docker. It is given all NVIDIA's GPUs where a CDI spec tells of them (`nvidia-ctk cdi generate` writes one, in `/etc/cdi` or `/var/run/cdi`), and `/dev/dri`, Intel's and AMD's, otherwise. `--device` names the GPU instead, as the runtime's `--device` takes it, and may be repeated: `--device nvidia.com/gpu=0`, `--device /dev/dri/renderD129`. Where no GPU works the session draws on the CPU. Where the NVIDIA CDI spec has the `disable-device-node-modification` hook, which mounts over the container's `/proc`, `aperture run` stops and says how to make the spec again without it; `--shared-proc` runs the session anyway, with the browser sharing the container's `/proc` and seeing its other processes.
- `--feature` turns on what the session offers, as for the image: `--feature mcp,cdp,recordings`. `--tunnel` attaches a tunnel to the session as well, and `--route` routes through it.
- `--engine` (`APERTURE_ENGINE`) selects the browser. The session is kept in `--data`: `~/.local/share/aperture/session` on Linux by default and the volume `aperture-session` in a container. Firefox and WebKitGTK append `-firefox` and `-webkit` to these defaults. If you name a directory or volume yourself, use a separate one for each browser.

`aperture-runner browser install --engine firefox` downloads Firefox ahead of time. Leave off `--engine` for Chromium or use `--engine webkit` for WebKitGTK. The flake's packages and the image already include all three browsers.

## Recording a tab

A recording captures a tab's raw video, the cursor's position and appearance, and a journal of what automation did. The raw video has a clean picture. When the recording stops, the editor draws the cursor onto the edited video and writes where it appeared in the timeline.

| Option | What it does | Default |
|---|---|---|
| `capture` | `continuous` keeps the tab from start to stop; `bursts` keeps only the stretches around what automation did | `continuous` |
| `idle` | `cut` leaves out the stretches in which nothing happens, `speed` plays them faster; a caption is kept at normal speed for as long as it takes to read, and shows for as long as it asked over what follows; continuous capture only | none |
| `idle_by` | With `idle`, what tells that nothing happens: `motion`, the picture standing still, or `actions`, no action of automation whatever the picture does, for a take paced by an agent's calls. Calls that only read the page or wait on it (`wait_for`, `snapshot`, `screenshot`, `eval`) are no action | `motion` |
| `cuts` | Stretches to leave out (`discard`), play faster (`speed`, with a `speed` of 1 to 32) or keep alone (`trim`), each `from` and `to` a mark's name or ms of the raw video, the start and the end when left out. Said after the take, kept with the options, and applied as the take's own `discard` and `speed` are | none |
| `ripple` | Marks clicks | `false` |
| `fps` | The edit's frames a second, 1 to 60. The raw video has 60 at most, so more would only repeat them | `60` |
| `motion_threshold` | The share of the picture, 0 to 1, that must change for something to have happened | `0.0002` |
| `burst` | A burst's sizes in ms: `lead_ms`, `tail_ms`, `settle_ms`, `max_tail_ms` | `500`, `800`, `400`, `3000` |

While a recording runs, automation shapes its edit beside the options: `mark` names a point, `speed` plays a stretch faster (from now until asked again, or between two marks), and `discard` leaves a stretch out, from a mark to now or to another mark, as after a failed attempt, so the take goes on without it. Captions and zooms of a discarded stretch go with it. They are in the journal, hold in every edit made of the recording, and are told in the timeline's events.

The raw video stays, so the edit is made again with other options whenever the cut is wrong. The new edit takes the place of the one before, under the same file name, and the recording tells which options made the one there is (`edit.options`, `edit.made_at_ms`). It is refused while an edit of that recording is being made, and for a recording whose raw video was removed from the session's files. Recordings of the session's earlier runs are edited again as well.

- **In the workbench**, **Stop recording** in the recording menu stops with what that browser last chose under **When a recording stops**, in the same menu. A finished recording has **Edit again…** in its player.
- **Over MCP**, `recording` with `action: "stop"` takes the options, and `action: "edit"` makes the edit again.
- **Over HTTP**, `POST /recordings/{id}/stop` and `POST /recordings/{id}/edit` take them as a JSON body.

The session's **automation pace** controls pointer travel and typing in every tab. Set it to `instant`, `fast` (the default), or `slow` with the `pace` tool, `PUT /pace`, or **Automation pace** in the workbench's menu. The setting persists when the session is suspended. At `slow`, the pointer takes about 1.4 times as long to travel as it does at `fast`. Text is typed at about a person's speed, with longer text typed in quick bursts.

A tool call answers once it is done. Where a reverse proxy stands between the caller and the session, one that is silent for about a minute may be cut off while it goes on: keep a `wait_for` under 50 s a call (`timeout: 50000`), and call it again to wait longer.

## Putting files into a session

A file is put among a session's uploads for a page to take: from the workbench's files panel, by dropping it onto the session, or with `uploads:w` over HTTP.

- **In the workbench** a file goes a piece of 64 MiB at a time, as [tus 1.0](https://tus.io/protocols/resumable-upload) has it. A piece that fails is sent again, and a file whose connection dropped, or that is picked again after the page was loaded again, goes on where it left off. The panel shows how far it is, and its cancel button gives it up.
- **With the CLI**, `aperture upload <session-id> <file>` sends the same resumable chunks over tus 1.0 and prints `uploads/<name>`. `aperture upload --url "<url>" <file>` does the same with the write link of `sessions.file_link`, with no login.
- **Over HTTP**, `PUT /uploads/{name}` takes the body as the file, or `POST /uploads` and then `PATCH` send it in pieces with any tus client.

A file larger than [`uploadMaxSize`](configuration.md#settings), 1 GiB unless an admin says more, is refused before it is sent, and so is one the node's disk has no room for.

## Secrets through files

A token, a key or a password moves between a page and the caller as a session file, so the value never shows up in a tool's result:

- **Out of a page**, the `download` tool evaluates what `eval` would and saves the result as `downloads/<name>` instead of returning it. Give it a field by `ref` or `selector`, or an `expression`, such as one that `fetch`es inside the page. Or give it the `sha` of a value a result showed masked (see [Secrets in what tools return](redaction.md)), in place of a tab and what to evaluate. It answers with the file's `path`, its `size` and its `sha`, the digest a mask of the same value shows. The caller fetches the file like any download (`sessions.file_link`, or `GET /files/downloads/<name>`). It needs the session's `downloads` feature.
- **Into a page**, `fill` takes `value_file` in place of `value`, in `fields` too, and `eval` takes `arg_file` in place of `arg`. Each names a session file, such as an upload put there first. `fill` reports how many characters it typed, not which ones.

Once a value moves this way, the tool results that follow show `[secret <path>]` in its place, a snapshot's and an `eval`'s too, if the value is 8 characters or longer. The runner keeps that list in memory, so a restarted or resumed session no longer masks values from before. A secret file stays until `files` deletes it (`action: "delete"`) or the session is deleted, so delete it once you have fetched it. Like every session file, it never goes into a snapshot, but it moves with the session when the session is suspended to a session store.

## Embedding a session

A page of yours shows a session with a ticket. Your backend holds the API token and asks for the ticket; the page never sees the token.

1. **The backend asks for a ticket**, saying what its holder may do. With no `access` they watch, which takes `sessions:read`; with any, the token needs `sessions:write`.

   ```sh
   api -X POST "$APERTURE_URL/api/control/sessions/$SESSION/tickets" \
     -d '{"name":"Ada","access":{"input":"rw","tabs":"rw","lease":"rw","clipboard":"rw"}}'
   # {"data": {"ticket": "…", "expiresAt": "…", "url": "https://aperture.example.com/n/<node>/sessions/<id>/?token=…"}}
   ```

   The areas of `access` are `input`, `tabs`, `lease`, `sound`, `clipboard`, `uploads`, `downloads`, `recordings`, `proxy`, `mcp`, `cdp`, `tunnel`, each `r`, `w` or `rw`.

2. **The page shows the session.** What comes before the `?` of `url` is the session's base. With React:

   ```sh
   npm install @aperture-browser/session-react@beta react react-dom effect
   ```

   ```tsx
   import { ApertureSession } from "@aperture-browser/session-react";
   import "@aperture-browser/session-react/styles.css";

   /** `admission` is what the backend was answered with. */
   export function Browser({ admission }: { admission: { url: string; ticket: string } }) {
     const [base = admission.url] = admission.url.split("?");
     return (
       <div style={{ height: "100dvh" }}>
         <ApertureSession
           url={base}
           token={admission.ticket}
           name="Ada"
           features={{ recordings: false, files: false }}
         />
       </div>
     );
   }
   ```

   The workbench fills its parent, which needs a height. Without React, [`@aperture-browser/session-element`](../packages/session-element) is the same workbench as a custom element that brings React with it:

   ```html
   <script type="module">
     import "@aperture-browser/session-element";
   </script>

   <aperture-session url="BASE" token="TICKET" name="Ada" hide="recordings files" style="height: 100dvh"></aperture-session>
   ```

Things to know:

- **`url` by itself is a page too.** Opening the ticket's `url` in a browser, or in an `<iframe>`, shows the session's own workbench with nothing to install.
- **A ticket runs out**, after ten minutes by default. A page that is open stays connected; ask for a fresh ticket when the page is opened again.
- **The path changes** when a session moves to another node. Take the base from a fresh ticket's `url`, not from one you stored.
- **Another origin than Aperture's** gets the picture, input, tabs and sound. What the workbench fetches from the session over HTTP, such as its files and recordings, is held to [the origins the node names](configuration.md#origins-cors-and-embedding), and through the proxy is not open to other origins yet: leave `files` and `recordings` out, as above, or serve the page from Aperture's origin.
- `features` leaves parts of the workbench out, and `contributions` adds to its menus and toolbar. [`@aperture-browser/session-client`](../packages/session-client) is the client under both, for a page that draws everything itself. It runs [without a page](../packages/session-client/README.md#without-a-web-page) too, for a native app.

## Share links

A share link lets someone with no account into one session, to watch or to control, until it runs out or is taken back. In the console it is **Share** on a session; over the API:

```sh
api -X POST "$APERTURE_URL/api/control/sessions/$SESSION/shares" \
  -d '{"name":"For the reviewer","role":"watch","expiresInHours":24}' | jq -r .data.url
# https://aperture.example.com/share/<id>#<secret>
```

The `url` is told once. Whoever opens it says what the others are to call them and is shown the session's workbench and nothing else: a guest who controls gives input, changes tabs and has the clipboard and, on Chromium, the sound; files, routing, automation and DevTools are no guest's. `DELETE /api/control/sessions/{id}/shares/{shareId}` takes the link back and puts its guests out at once.

For someone who has an account and is to look now, a ticket's `url` does the same without a link to keep.

## The Companion extension

The Aperture Companion is an extension for a Chromium browser of your own. It takes the tabs you choose, with what their sites keep in your browser, and opens them in a new session, signed in as you were: this is called a teleport. It can put them into a snapshot instead, for sessions to start from later. Teleports use Chromium and can only start from Chromium snapshots.

**Loading it.** Each release has an `aperture-companion-<version>.zip`. Extract it, open `chrome://extensions`, turn on **Developer mode** and choose **Load unpacked** on the extracted directory. From a checkout, `pnpm --filter @aperture-browser/companion build` and load `extensions/aperture-companion/dist`.

**Connecting.** Open the extension, enter `$APERTURE_URL` and choose one of:

- **Connect with Aperture.** A window opens on the console: sign in and approve what the extension asks for. It is listed under **Account**, **Connections**, and is taken back there; removing the connection in the extension takes it back as well.
- **Use API token instead.** An `apc_…` token with `sessions:write`. Add `snapshots:read` to start sessions from snapshots, and `snapshots:write` to teleport into a snapshot.

Either way the token stays in the extension's own storage on that machine. Where the account is in workspaces, the extension asks which one a teleport goes to; **Personal** is the account's own.

**What a teleport moves.** For every tab you choose, and every frame in it:

| | |
|---|---|
| Cookies | Those the frames could send, `HttpOnly` ones included, and those the browser keeps apart for the site a frame is embedded in |
| Local storage, IndexedDB, Cache Storage, private files (OPFS) | Of each origin, on its own and as it is embedded in the tab's page. Dates, bytes, maps, files and Web Crypto keys that may be exported keep their kind |
| Session storage, `window.name`, `history.state` | Of each tab, there before the page's own scripts run |
| What the page shows | Form values, editable text, what has the focus, the selection, and how far the page and its parts are scrolled |
| The tabs themselves | Each at its address; one that another opened keeps it as its opener |

**What it cannot move:** files chosen in a form, keys that may not leave the browser, what a page keeps in memory alone, the inside of a closed shadow root, the document state of frames (their storage is moved), and cache entries the browser does not let a page read. Each origin's databases, caches and files are taken up to 32 MiB a kind, and a whole teleport up to 48 MiB: what is left out for its size is said when the teleport ends. Pages are loaded again in the session, so a site sees a new browser at another address with your cookies; some sites sign such a browser out.

A teleport into a session is done once the session is created: its page opens at once and says that it is being restored, and what is put in, while the tabs arrive behind. Nothing is pressed in it until all of it is in.

A teleport into a snapshot makes a session, waits until it is restored, takes a snapshot of it at rest and deletes the session; the extension says which of these it is at. What a page shows does not outlast that; cookies and storage do. A snapshot name that is taken already in the place you chose is refused before anything is made.
