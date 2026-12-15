# Recordings

A recording is one tab's video, with the pointer drawn in it, and a journal of what automation did meanwhile. When it stops, the edit is made of it: a second video with the cuts, speed-ups, captions, zooms and click ripples asked for, and a timeline that maps one to the other. The raw video stays, and the edit is made again from it with other options whenever the cut is wrong.

Everything below is the MCP `recording` tool, with `action` and the `session_id`. The session's own routes do the same: `POST /recordings`, `/recordings/{id}/stop`, `/recordings/{id}/edit`, and `POST /recordings/annotations/{kind}` for what the `recording` tool does while one runs ([session.md](session.md)).

## The actions

| `action` | Takes | Does |
|---|---|---|
| `start` | `tab`, `follow` | Records `tab` (the newest when left out) from now on and returns its `id`. With `follow: true` it goes on with whichever tab a tool acts on, in the same video |
| `retarget` | `id`, `tab` | Goes on with another tab, in the same video. The picture takes that tab's size |
| `caption` | `text`, `duration_ms` | Shows `text` (up to 200 characters) from now on, for `duration_ms` (default 3000, 200 to 30000) |
| `focus` | `rect`, `selector` or `pointer`, `zoom`, `duration_ms` | Zooms (above 1, at most 4) on a fixed area, an element it follows as the page moves, or the pointer, until `reset_focus`, the next `focus`, the stop, or a minute. With `duration_ms` it waits that long and zooms out |
| `reset_focus` | | Zooms out |
| `attention` | `x`,`y` or `selector`, `radius`, `loops`, `duration_ms` | Circles the pointer around a place, and waits until it is done |
| `mark` | `name` | Names this point, for `speed` and `discard` to begin or end at. Setting a name again moves it |
| `speed` | `speed`, `from`, `to` | Plays a stretch `speed` times faster (1 to 32). Without `from`: from now until `speed` is asked again, `speed: 1` to play on as it was. With `from`: from that mark to mark `to`, or to now |
| `discard` | `from`, `to` | Leaves the stretch from mark `from` to mark `to`, or to now, out of the edit. Captions and zooms set in it go with it |
| `stop` | `id`, edit options | Ends the recording and returns at once; the edit is made after |
| `edit` | `id`, edit options | Makes the edit again from the same raw video, in place of the one before. Refused while one is being made |
| `status`, `list` | `id` | What a recording is now; every recording |

An annotation names its recording by `id` where several run. Positions are CSS pixels of the tab's viewport; a `selector` is of its top document. How the pointer travels is the session's `pace` (`instant`, `fast`, `slow`), the same for every recording, and in the raw video: a later edit does not change it.

## Edit options

Given to `stop`, and to `edit` for another cut. Left out, the edit is the whole recording at 60 frames a second.

| Option | Values | Effect |
|---|---|---|
| `capture` | `continuous` (default), `bursts` | `bursts` keeps only the stretches around tool calls, focuses, attention and captions |
| `idle` | `cut`, `speed` | Of a continuous capture: leaves out, or plays at 8×, the stretches in which nothing happens. A caption is kept at normal speed for as long as it takes to read, and shows for its whole `duration_ms` over what follows |
| `idle_by` | `motion` (default), `actions` | With `idle`: what tells that nothing happens. `motion`: the picture stands still and the journal has nothing. `actions`: the journal has nothing, whatever the picture does: no input, navigation, caption, focus or attention, beyond a second after each. Calls that only read or wait (`wait_for`, `snapshot`, `screenshot`, `eval`) are no action, so polling is cut too |
| `cuts` | `[{action, from, to, speed}]` | After the take: `discard` leaves a stretch out, `speed` plays it `speed` (1 to 32) times faster, `trim` keeps it alone. `from`/`to` are a mark's name or ms of the raw video, the start and the end when left out. Kept with the options, so an `edit` with them makes the same cut |
| `ripple` | bool | Marks clicks with a ring |
| `motion_threshold` | 0 to 1, default 0.0002 | The share of the picture that must change for something to have happened |
| `fps` | 1 to 60, default 60 | The edit's frames a second |
| `burst` | `lead_ms`, `tail_ms`, `settle_ms`, `max_tail_ms` | A burst's sizes, default 500, 800, 400, 3000 |

Marks, speeds and discards apply on top of whatever the options cut: a stretch `idle` already plays at 8× and that `speed` plays at 4× plays at 32×.

Choosing:

- An agent's demo, paced by its own calls: `idle: "speed"` or `"cut"` with `idle_by: "actions"`. By `motion` a spinner, a progress bar or a streaming answer counts as something happening, and the pauses while the agent thinks stay in.
- A take driven by a person: `idle` with the default `idle_by`.
- A short clip of a few clicks: `capture: "bursts"`.

## What a stop gives

`stop` returns the recording with `file`, the raw video, and `journal`. Poll `status` until `edit.state` is `finished`: `edit.file` is the edited video (`recordings/<id>.edited.mp4`), `edit.timeline` the timeline, `edit.options` what made them. `failed` comes with `edit.failure`. Fetch a file with `files` and `sessions.file_link`.

The timeline has `duration_ms` and `edited_duration_ms`, `map` (each kept stretch with `raw_start_ms`, `raw_end_ms`, `speed`, `edited_start_ms`), and `events`: every journal entry, marks, speeds and discards included, with `at_ms`/`end_ms` in the raw video and `edited_at_ms`/`edited_end_ms` in the edit. A time in a stretch that was cut falls where it was cut.

## Recording a demo

### Before recording

Rehearse the whole flow once with nothing recording: it shows where pages wait, what pops up and which elements are covered. Then put the page in the state the video starts from:

- Give the tab the size the video should have, as its own: `tabs` with `action: "viewport"`, the `tab`, `width: 1920` and `height: 1080` (`emulate`'s `viewport` does the same). The picture is then that size, and stays so while people only watch; otherwise the tab has the size of whoever holds it, such as a person's window. Tabs its pages open, such as a link to a new tab, come at the same size.
- Accept or close cookie banners, close feedback popups, chat bubbles and side panels, collapse a big sidebar that is not part of the story.
- Clear what the app remembers from the rehearsal: filters, search fields, drafts, open dialogs, a scrolled position.
- `pace` `slow` for a demo a viewer follows step by step; `fast` otherwise.

### While recording

- Navigate on camera by clicking the links and buttons a viewer can see. `navigate` shows no pointer: the page just changes.
- Do every step with the input tools, never with `eval`: a field `eval` fills, a button it clicks or a page it scrolls changes on screen with no pointer or keys, and a viewer cannot tell what happened. `eval` reads; on a tab that is recorded or a person watches, its result names what it changed when it changed something.
- One short caption per feature, sent just before the action it explains. Send the caption and the action back to back, with no thinking between them, so there is no dead air.
- To show a result up close (a confirmation, an answer, a changed row), scroll it into view first, then `focus` on its `selector` and `reset_focus` once it was seen.
- Wait in calls of 50 s at most (`wait_for` with `timeout: 50000`) and call again: a proxy between you and the session may cut off a call silent for a minute.
- Wrap a long wait, such as a page building a report or an answer streaming in, in `speed` (e.g. `speed: 8` before, `speed: 1` after), or between two marks.
- Where something failed mid-take (a wrong click, a page that glitched), do not start over: `mark` before each step that may fail, and after a failure `discard` from that mark to now, then try the step again. The edit goes on from the mark as if the failure never happened.
- A link whose left part is covered by a hover preview or a tooltip is clicked on its right part (`position` of `click`), or the click fails on what covers it.

### After recording

1. `stop` with the options chosen above, and poll `status` until the edit is `finished`.
2. Check the edit before handing it over: take frames of it every few seconds into a contact sheet (e.g. `ffmpeg -i edited.mp4 -vf "fps=1/5,scale=480:-1,tile=6x5" sheet.png`) and look at it. Look for popups, blank pages, a wrong state, a caption over the wrong thing, a stretch that should have been cut.
3. A cut that is wrong is `edit` with other options, from the same raw video; the marks, speeds and discards of the take hold in every edit. A failure nobody discarded while recording is cut with `cuts`, between its marks or by the raw video's ms that the timeline gives; pass the same `cuts` again with every later `edit`.
4. Deliver one file: the final edited video, not the raw one, nor several takes.
