import { buttonVariants } from "@aperture-browser/ui/control-styles";
import { Effect, Option, Schema, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Query, Renderer, UiSchema } from "effect/ui";
import { Html, HtmlKeyboard } from "effect/ui/html";

const TimelineEvent = Schema.Struct({
  kind: Schema.String,
  edited_at_ms: Schema.Number,
  edited_end_ms: Schema.Number,
  tool: Schema.optional(Schema.String),
  ok: Schema.optional(Schema.Boolean),
  text: Schema.optional(Schema.String),
});
const TimelineFile = Schema.Struct({
  edited_duration_ms: Schema.Number,
  events: Schema.Array(TimelineEvent),
});
const Segment = Schema.Struct({
  start: Schema.Number,
  end: Schema.Number,
  label: Schema.String,
  kind: Schema.Literals(["call", "run", "mark"]),
  failed: Schema.Boolean,
});
type Segment = typeof Segment.Type;

const Track = Schema.Struct({ duration: Schema.Number, segments: Schema.Array(Segment) });

const MOTION = new Map([
  ["move", "Pointer movement"],
  ["wheel", "Scrolling"],
  ["key", "Typing"],
  ["input", "Input"],
]);

function summarize(timeline: typeof TimelineFile.Type): typeof Track.Type {
  const segments: Segment[] = [];
  const previous = new Map<string, number>();
  for (const event of timeline.events) {
    const start = event.edited_at_ms;
    const end = event.edited_end_ms;
    const motion = MOTION.get(event.kind);
    const index = previous.get(event.kind);
    if (motion !== undefined && index !== undefined) {
      const prior = segments[index];
      if (prior !== undefined && start - prior.end < 200) {
        segments[index] = { ...prior, end: Math.max(prior.end, end) };
        continue;
      }
    }
    const label = event.tool ?? motion ?? event.text ?? event.kind;
    if (motion !== undefined) previous.set(event.kind, segments.length);
    segments.push({
      start,
      end,
      label,
      kind: event.kind === "call" ? "call" : motion === undefined ? "mark" : "run",
      failed: event.ok === false,
    });
  }
  return { duration: timeline.edited_duration_ms / 1000, segments };
}

class ReadTrack extends Query.Service<ReadTrack>()("workbench/RecordingTrack", {
  args: { url: Schema.NullOr(Schema.String) },
  success: Schema.NullOr(Track),
  staleTime: "Infinity",
}) {}

export const recordingTrackLayer = ReadTrack.toLayer(({ url }) =>
  url === null
    ? Effect.succeed(null)
    : HttpClient.get(url).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(TimelineFile)),
        Effect.map(summarize),
        Effect.orElseSucceed(() => null),
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      ),
);

const Message = UiSchema.TaggedEnum({
  Heard: {
    position: Schema.Number,
    duration: Schema.Number,
    playing: Schema.Boolean,
    muted: Schema.Boolean,
  },
  Seek: { position: Schema.Number },
  SeekBy: { delta: Schema.Number },
  TogglePlay: {},
  ToggleSound: {},
  Pointed: { label: Schema.NullOr(Schema.String) },
  Refused: { reason: Schema.String },
});
const Events = UiSchema.TaggedEnum({ Playback: { playing: Schema.Boolean } });
const Media = Html.ref("RecordingVideo", "video");
const ObserveMedia = Mount.makeStream("ObserveRecordingMedia", {}, (video: HTMLVideoElement) =>
  Stream.mergeAll({ concurrency: "unbounded" })([
    Stream.make(undefined),
    ...[
      "timeupdate",
      "loadedmetadata",
      "durationchange",
      "play",
      "pause",
      "volumechange",
      "ended",
    ].map((event) => Stream.fromEventListener(video, event)),
  ]).pipe(
    Stream.map(() =>
      Message.Heard({
        position: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        playing: !video.paused && !video.ended,
        muted: video.muted,
      }),
    ),
  ),
);

const Seek = Command.make(
  "SeekRecordingVideo",
  { args: { position: Schema.Number } },
  ({ position }) =>
    Renderer.Refs.use((refs) => refs.lookup(Media)).pipe(
      Effect.tap((found) =>
        Effect.sync(() => {
          if (Option.isSome(found) && Number.isFinite(found.value.duration)) {
            found.value.currentTime = Math.max(0, Math.min(found.value.duration, position));
          }
        }),
      ),
      Effect.as(Component.noop),
    ),
);
const Play = Command.make(
  "SetRecordingPlayback",
  { args: { playing: Schema.Boolean } },
  ({ playing }) =>
    Renderer.Refs.use((refs) => refs.lookup(Media)).pipe(
      Effect.flatMap((found) => {
        if (Option.isNone(found)) return Effect.succeed(Component.noop);
        const video = found.value;
        if (!playing) return Effect.sync(() => video.pause()).pipe(Effect.as(Component.noop));
        return Effect.tryPromise({
          try: () => video.play(),
          catch: (error) =>
            Message.Refused({
              reason: error instanceof Error ? error.message : "The recording could not be played.",
            }),
        }).pipe(Effect.as(Component.noop), Effect.catch(Effect.succeed));
      }),
    ),
);
const Sound = Command.make("ToggleRecordingSound", {}, () =>
  Renderer.Refs.use((refs) => refs.lookup(Media)).pipe(
    Effect.tap((found) =>
      Effect.sync(() => {
        if (Option.isSome(found)) found.value.muted = !found.value.muted;
      }),
    ),
    Effect.as(Component.noop),
  ),
);

export const RecordingPlayer = Html.component({
  name: "WorkbenchRecordingPlayer",
  props: Schema.Struct({
    file: Schema.String,
    preview: Schema.NullOr(Schema.String),
    timeline: Schema.NullOr(Schema.String),
    controlsShown: Schema.Boolean,
  }),
  model: Schema.Struct({
    duration: Schema.Number,
    position: Schema.Number,
    playing: Schema.Boolean,
    muted: Schema.Boolean,
    pointed: Schema.NullOr(Schema.String),
    error: Schema.String,
  }),
  message: Message,
  events: Events,
  queries: { track: { query: ReadTrack, args: ({ props }) => ({ url: props.timeline }) } },
}).make({
  init: () => ({
    duration: 0,
    position: 0,
    playing: false,
    muted: false,
    pointed: null,
    error: "",
  }),
  update: {
    Heard: ($, { duration, position, playing, muted }) => {
      const updated = $.evolve({ duration, position, playing, muted });
      return playing === $.model.playing ? updated : updated.emit(Events.Playback({ playing }));
    },
    Seek: ($, { position }) => $.run(Seek.make({ position })),
    SeekBy: ($, { delta }) => $.run(Seek.make({ position: $.model.position + delta })),
    TogglePlay: ($) => $.evolve({ error: "" }).run(Play.make({ playing: !$.model.playing })),
    ToggleSound: ($) => $.run(Sound.make()),
    Pointed: ($, { label }) => $.evolve({ pointed: label }),
    Refused: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const track = Option.getOrNull(AsyncResult.value(h.queries.track));
    const duration = Math.max(model.duration || track?.duration || 0, 0.001);
    const share = (ms: number) => `${Math.max(0, Math.min(100, ms / (duration * 10)))}%`;
    const timeLabel = (seconds: number) =>
      `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
    return h.div.attr("class", "effect-recording-player").children(
      h.video
        .key(h.props.file)
        .ref(Media)
        .onMount(ObserveMedia())
        .attr("src", h.props.file)
        .attr("poster", h.props.preview ?? undefined)
        .attr("data-kept-shown", "recording")
        .attr("playsinline", "")
        .attr("tabindex", "0")
        .on(
          "keydown",
          HtmlKeyboard.shortcuts([
            { key: " ", message: Message.TogglePlay() },
            { key: "ArrowLeft", message: Message.SeekBy({ delta: -5 }) },
            { key: "ArrowRight", message: Message.SeekBy({ delta: 5 }) },
          ]),
          { preventDefault: true },
        )
        .on("click", Message.TogglePlay()),
      h.div
        .attr("class", "effect-recording-playback")
        .attr("data-kept-bars", h.props.controlsShown ? "shown" : "hidden")
        .children(
          h.button
            .attr("type", "button")
            .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
            .attr("aria-label", model.playing ? "Pause" : "Play")
            .on("click", Message.TogglePlay())
            .children(model.playing ? "Pause" : "Play"),
          h.div.attr("class", "effect-recording-timeline").children(
            h.div.attr("class", "effect-recording-events").children(
              (track?.segments ?? []).map((segment, index) =>
                h.button
                  .key(`${index}:${segment.start}`)
                  .attr("type", "button")
                  .attr("aria-label", segment.label)
                  .attr("tabindex", "-1")
                  .attr("data-kept-call", segment.kind === "call" ? "" : undefined)
                  .attr("data-kept-run", segment.kind === "run" ? segment.label : undefined)
                  .attr("data-kept-mark", segment.kind === "mark" ? "" : undefined)
                  .attr("data-failed", segment.failed ? "" : undefined)
                  .attr(
                    "style",
                    `left:${share(segment.start)};width:calc(${share(segment.end)} - ${share(segment.start)})`,
                  )
                  .on("pointerenter", Message.Pointed({ label: segment.label }))
                  .on("pointerleave", Message.Pointed({ label: null }))
                  .on("click", Message.Seek({ position: segment.start / 1000 })),
              ),
            ),
            model.pointed === null
              ? null
              : h.span.attr("data-kept-track-tip", "").children(model.pointed),
            h.input
              .attr("type", "range")
              .attr("step", "0.05")
              .attr("min", "0")
              .attr("max", String(duration))
              .attr("data-kept-track", "")
              .attr("aria-label", "Position in the recording")
              .attr("aria-valuetext", timeLabel(model.position))
              .value(String(Math.min(model.position, duration)))
              .on("input", ({ value }) => {
                const position = Number(value);
                return Number.isFinite(position) ? Message.Seek({ position }) : undefined;
              }),
          ),
          h.span.attr("class", "effect-recording-time").children(timeLabel(model.position)),
          h.button
            .attr("type", "button")
            .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
            .on("click", Message.ToggleSound())
            .children(model.muted ? "Unmute" : "Mute"),
        ),
      model.error === "" ? null : h.p.attr("role", "alert").children(model.error),
    );
  },
});
