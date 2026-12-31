---
name: aperture
description: Operate an Aperture control plane and its browser sessions over MCP and HTTP. Use when a task creates, inspects, suspends, resumes or snapshots a session, drives a page in one, records it, moves files in or out, hands a session to a person, routes its network, or manages workspaces, service accounts and API tokens.
---

# Aperture

Aperture runs isolated browser sessions that people and agents watch and control together. One origin serves everything:

```bash
export APERTURE_URL="https://aperture.example.com"
export APERTURE_TOKEN="apc_…"   # an API token; leave unset when the MCP client signed in over OAuth
```

| Surface | Where | Source of truth |
|---|---|---|
| MCP | `$APERTURE_URL/mcp` | The server's tool list: every tool, its arguments and what it returns. Use it first. |
| Control API | `$APERTURE_URL/api/control/*` | `$APERTURE_URL/api/control/openapi.json`: every route, body and error. [control-plane.md](references/control-plane.md) adds what it leaves unsaid. |
| A session's own routes | `$APERTURE_URL<session.path>/*` | [session.md](references/session.md) |

## Credentials

- **MCP client with OAuth**: point it at `$APERTURE_URL/mcp`; it registers itself, and a person approves its scopes in the browser.
- **API token** (`apc_…`): `Authorization: Bearer $APERTURE_TOKEN` on `/mcp`, on `/api/control/*`, and on any route below a session's `path`.
- **Ticket**: a short-lived pass into one session, from `sessions.ticket`. Send it as a bearer token or as `?token=` on that session's routes.

A token does what its scopes name; writing includes reading. `sessions:read` sees sessions and watches them; `sessions:write` does everything else in one, the browser tools included; `snapshots:read`/`snapshots:write`; `workspaces:read`/`workspaces:write`; `events:read`; `tokens:write`; `admin`. Creating a session from a snapshot takes `snapshots:read` too. A refusal names the missing scope; `account.get` tells what the token in hand is for.

## Workflows

Tools are named as the MCP server lists them. Each has the same call in the control API.

### Drive a page

1. `sessions.create` (optionally `engine`, `label`, `tags`, `snapshot_id`, `workspace_id`). Keep its `id`: it is the `session_id` of every tool below. Done when `observedState` is `running`; poll `sessions.get` until then.
2. `navigate` with `session_id` and `url`; keep the `tab` it returns.
3. `snapshot` the tab; act on the refs it gives with `click`, `fill`, `type`, `press`, `select`; check with `snapshot` or `screenshot`.
4. End with `sessions.suspend` to keep the session, or `sessions.delete` to drop it with its profile and files.

To choose a browser, set `engine` on creation: `chromium` (default), `firefox` or `webkit` (WebKitGTK on Linux). With `snapshot_id`, omit `engine` to inherit the profile's browser. Use Chromium or Firefox for Workbench DevTools. Use Chromium for sound, mobile emulation, CDP or portable storage state.

A session without a snapshot is signed in nowhere. The browser tools are in the tool list from the start. Where one you expect is missing, as on a node of another version, `sessions.tools` lists what the session has and `sessions.call` calls one by name.

Secrets a page shows come back masked, as `«redacted slack-user-token xoxp-…(79) sha:1a2b3c4d»`; equal digests mean equal values. To use one, save it with `download` (`sha`, `name`) and fetch `downloads/<name>`. `reveal: true` on `snapshot`, `eval`, `execute`, `console` or `webmcp` returns a result unmasked: use it only when the task must read the value itself, as it lands in the transcript.

A session suspended with `sessions.suspend` stays suspended until `sessions.resume`.

A tab you open closes by itself once nothing was done in it for the session's own time, 15 minutes unless its settings say otherwise; `tabs` tells each tab's `auto_close`. A task that waits on a tab longer asks for more with `autoCloseAfter` (seconds) on `navigate` or `tabs` `new`, or `tabs` `auto_close` for a tab that is open; `keepOpen: true` is for a tab a person is to keep. A session may allow less, and the result says so. A call on a tab that closed so says it did: open the page again.

### Keep a signed-in profile

1. Sign in inside a session (hand it to a person for that: see below).
2. `sessions.promote` with a `name`. Its `id` is the `snapshot_id` later sessions start from.
3. To refresh it, promote again with `replaces: <old snapshot id>`.

Use the exact snapshot the user names; `snapshots.list` (`name`, `tag`) finds its id.

### Record what you do

1. `pace` with `pace: "slow"` for a demo, `"instant"` to have the pointer jump; left alone it is `fast`. It is the session's, for every recording, and stays until set again.
2. Give the tab the video's size: `tabs` with `action: "viewport"`, the `tab`, `width` and `height` (and `scale`). A tab otherwise has the size of whoever holds it, such as a person's window; one given its own size keeps it while people only watch, and tabs its pages open come at it too. `emulate`'s `viewport` does the same. `action: "viewport"` without `width` and `height` gives the size back.
3. `recording` with `action: "start"` and the `tab`; keep its `id`. Add `follow: true` to have it go on with whichever tab you act on.
4. Drive the page. Act with `click`, `fill`, `type`, `press`, `select`, `scroll` and `drag`, which the video shows with the pointer and keys; what `eval` changes happens with neither, and its result says so on a tab that is recorded or that a person watches. Keep `eval` for reading. `action: "caption"` with `text` where a viewer needs context; `focus` … `reset_focus` around what should be seen up close; `speed` around a long wait; `mark` before a step that may fail, and `discard` from it after a failure, then try again.
5. `action: "stop"` with the `id` and how the edit is cut: `capture: "bursts"` keeps only the stretches around what you did; `idle: "cut"` or `"speed"` shortens the quiet ones of a continuous capture, and `idle_by: "actions"` counts the stretches between your actions as quiet whatever moves on the page; `ripple: true` marks clicks; `fps: 30` halves the frames of the default 60, for a smaller file. With none of them the edit is the whole recording.
6. Poll `action: "status"` until `edit.state` is `finished`; `edit.file` is the edited video, `edit.options` what made it, `file` the raw one. `failed` comes with `edit.failure`.
7. The cut is wrong: `action: "edit"` with the `id` and other options makes the edit again from the same raw video, and it takes the place of the one before; `cuts` leaves out or speeds up stretches by mark or raw ms after the take; poll `status` as before. It is refused while an edit of that recording is being made, and for a recording whose raw video was removed. What the pointer did is in the raw video and does not change.
8. Fetch it: see the next workflow.

For a demo, prepare the page before recording and check the edit before delivering it: [recordings.md](references/recordings.md).

### Move files out and in

Out:
1. `files` lists the session's files; take the `path` (`recordings/….edited.mp4`, `screenshots/…`, `downloads/…`).
2. `sessions.file_link` with that `path` returns a `url` good for five minutes.
3. `curl -fsSLo out.mp4 "<url>"`. The URL needs no other credentials.

In:
1. `sessions.file_link` with `path: "uploads/<name>"` and `write: true` returns a `url` that takes that one file.
2. Over ~100 MB: `aperture upload --url "<url>" ./archive.zip`. It sends the file in chunks and resumes after a drop; run the same command again to go on. It needs no login and no API token: the name and the ticket come from the URL. Once the upload has started, the link keeps working past its expiry while chunks keep coming.
   Smaller files: `curl -fsS -T ./report.pdf "<url>"`.
   Without the MCP: `aperture upload <session_id> ./archive.zip`, with `APERTURE_URL` and `APERTURE_TOKEN` set.
3. Pass `uploads/<name>` to `file_chooser` with `action: "answer"` after clicking the page's upload control: it hands the page an uploaded file of any size. Or get `absolute` from `files` (`directory: "uploads"`) and pass it to `upload` (up to 50 MB).

### Move a secret without reading it

Never `snapshot`, `eval` or `screenshot` a token, key or password to read it: the value lands in the transcript. Move it as a file instead.

Out of a page:
1. `download` with the `tab`, a `name` (`token.txt`), and the field's `ref`/`selector`, or an `expression` for a computed value (`fetch(…).then(r => r.json()).then(j => j.token)`). It answers with only `path`, `size` and `sha`, the digest a mask of the same value shows. For a value a result already showed masked, pass its `sha` (from `«redacted … sha:1a2b3c4d»`) and the `name`, without a `tab`.
2. `sessions.file_link` with that `path`, then `curl -fsSLo token.txt "<url>"`.
3. `files` with `action: "delete"` and the `path`.

Into a page:
1. Upload the file as above, to `uploads/<name>`.
2. `fill` with `value_file: "uploads/<name>"` in place of `value` (in `fields` too), or `eval` with `arg_file` in place of `arg`.

After a value moves either way, later results show `[secret <path>]` where it would appear, if it has 8 or more characters. Do not rely on that mask: it lasts only until the session restarts.

### Hand a session to a person

- **Someone with an account, now**: `sessions.ticket` returns a `url` that opens the session's workbench. Without `access` they watch; to let them act, pass `access: {"input":"rw","tabs":"rw","lease":"rw","clipboard":"rw"}`. The link lets them in for about ten minutes; a page that is open stays open.
- **Someone without an account, or for later**: `shares.create` with `name`, `role` (`watch` or `control`) and `expires_in_hours`. Its `url` is told once. `shares.revoke` puts its guests out.

Then wait for the person to say they are done; `snapshot` shows what they left.

### Route the session's network

`sessions.set_proxy` replaces the session's routing; `sessions.proxy` reads it; `null` turns it off. The first rule whose `match` (`host`, `host:port`, `*.suffix`, `*`, an address, a network such as `10.0.0.0/8`, IPv6 with a port as `[::1]:443`) fits decides, by `via`: `direct`, `refuse`, `local`, an upstream's name, or a proxy URL.

```json
{"upstreams": {"exit": {"url": "socks5://user:pass@proxy.example:1080"}},
 "rules": [{"match": "*.internal.example", "via": "refuse"}, {"match": "*", "via": "exit"}]}
```

To reach a service on your own machine from the session's browser:
1. `sessions.set_proxy` with `{"rules": [{"match": "localhost:3000", "via": "local"}]}`.
2. Leave running: `aperture tunnel <session_id>`, with `APERTURE_URL` and `APERTURE_TOKEN` set. It attaches again by itself when the session moves.
3. `navigate` to `http://localhost:3000`. Done when the page loads.

### Work in a workspace

A session or snapshot made with a `workspace_id` belongs to all the workspace's members. `workspaces.list` gives the ids; `workspaces.create`, `workspaces.admit` (`account_id`, `role`: `member` or `admin`), `workspaces.dismiss` and `workspaces.members` manage one. `sessions.list` and `snapshots.list` take `workspace_id` (`none` for the account's own). An admin sees every workspace but reaches the sessions and snapshots only of those they are in, and nobody else's own: to reach a workspace's, they join it with `workspaces.admit` and their own `account_id`.

Service accounts, people and API tokens are made over the control API alone: [control-plane.md](references/control-plane.md).

## Route by branch

- Accounts, service accounts, API tokens, token resources, what an error looks like, session states: [control-plane.md](references/control-plane.md)
- Recording actions, edit options, the timeline, and how to record a demo: [recordings.md](references/recordings.md)
- A session's own HTTP routes, DevTools (CDP), storage state, screenshots, tickets and their access areas: [session.md](references/session.md)
