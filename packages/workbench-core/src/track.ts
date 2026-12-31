import type { RecordingTimeline, TimelineEvent } from "./hooks/use-timeline.ts";

/** Pointer moves, wheel turns and keys no further apart than this are one run of them. */
const RUN_GAP_MS = 300;
/** What is this near to the pointer is meant by it, as a share of the whole track. */
const NEAR = 0.012;
const EVENTS_TOLD = 4;
const RUNS_TOLD = 2;
const SHORTEST_TOLD_MS = 100;

/** What is on the track, in milliseconds of the video that plays. */
export interface TrackPart {
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

/** A tool of the automation. */
export interface TrackCall extends TrackPart {
  readonly isFailed: boolean;
}

/** A moment, such as a click or a caption. */
export interface TrackMark extends TrackPart {
  readonly kind: string;
}

/** What the edit cut or sped up. */
export interface TrackStretch extends TrackPart {
  readonly isCut: boolean;
}

export interface RecordingTrack {
  readonly calls: readonly TrackCall[];
  readonly marks: readonly TrackMark[];
  /** Many small events in a row, each run of them as one. */
  readonly runs: readonly TrackPart[];
  readonly stretches: readonly TrackStretch[];
}

const RUNS = [
  { kind: "move", label: "pointer moves" },
  { kind: "wheel", label: "scroll" },
  { kind: "key", label: "typing" },
  { kind: "input", label: "input" },
];

const NO_TRACK: RecordingTrack = { calls: [], marks: [], runs: [], stretches: [] };

export function trackOf(timeline: RecordingTimeline | undefined, isRaw: boolean): RecordingTrack {
  if (timeline === undefined) {
    return NO_TRACK;
  }
  const { events } = timeline;
  const spanOf = (event: TimelineEvent) =>
    isRaw
      ? { start: event.at_ms, end: event.end_ms }
      : { start: event.edited_at_ms, end: event.edited_end_ms };
  return {
    calls: events
      .filter(({ kind }) => kind === "call")
      .map((event) => ({
        ...spanOf(event),
        label: eventLabel(event),
        isFailed: event.ok === false,
      })),
    marks: events
      .filter(({ kind }) => kind !== "call" && !RUNS.some((run) => run.kind === kind))
      .map((event) => ({ ...spanOf(event), label: eventLabel(event), kind: event.kind })),
    runs: RUNS.flatMap(({ kind, label }) =>
      runsOf(events.filter((event) => event.kind === kind).map(spanOf), label),
    ),
    stretches: stretchesOf(timeline, isRaw),
  };
}

function runsOf(
  spans: readonly Pick<TrackPart, "start" | "end">[],
  label: string,
): readonly TrackPart[] {
  const runs: TrackPart[] = [];
  for (const { start, end } of spans) {
    const before = runs.at(-1);
    if (before !== undefined && start - before.end <= RUN_GAP_MS) {
      runs[runs.length - 1] = { ...before, end: Math.max(before.end, end) };
    } else {
      runs.push({ start, end, label });
    }
  }
  return runs;
}

function stretchesOf({ map, duration_ms }: RecordingTimeline, isRaw: boolean) {
  const stretches: TrackStretch[] = [];
  const cut = (start: number, end: number) => {
    if (isRaw && end > start) {
      stretches.push({ start, end, label: "Cut from the edit", isCut: true });
    }
  };
  let before = 0;
  for (const piece of map) {
    cut(before, piece.raw_start_ms);
    before = piece.raw_end_ms;
    if (piece.speed > 1) {
      const lasts = (piece.raw_end_ms - piece.raw_start_ms) / piece.speed;
      stretches.push(
        isRaw
          ? {
              start: piece.raw_start_ms,
              end: piece.raw_end_ms,
              label: `${piece.speed}× faster in the edit`,
              isCut: false,
            }
          : {
              start: piece.edited_start_ms,
              end: piece.edited_start_ms + lasts,
              label: `${piece.speed}× faster than it happened`,
              isCut: false,
            },
      );
    }
  }
  cut(before, duration_ms);
  return stretches;
}

function eventLabel(event: TimelineEvent): string {
  const text = (field: string) => {
    const value = event[field];
    return typeof value === "string" ? value : undefined;
  };
  switch (event.kind) {
    case "call": {
      return `${text("tool") ?? "tool"}${event.ok === false ? " (failed)" : ""}`;
    }
    case "press": {
      const button = text("button") ?? "left";
      const times = event.count === 2 ? "double " : "";
      return button === "left" ? `${times}click` : `${times}${button} click`;
    }
    case "caption": {
      return text("text") ?? "caption";
    }
    default: {
      return event.kind;
    }
  }
}

export interface TrackThere {
  readonly told: readonly { readonly label: string; readonly lasts?: string | undefined }[];
  readonly stretch: string | undefined;
}

/** What is meant by pointing at `at` of a track that is `total` long. */
export function trackAt(
  { calls, marks, runs, stretches }: RecordingTrack,
  at: number,
  total: number,
): TrackThere {
  const near = total * NEAR;
  const isNear = ({ start, end }: Pick<TrackPart, "start" | "end">) =>
    start - near <= at && at <= end + near;
  const events = [
    ...calls.filter(isNear),
    ...marks.filter(({ start }) => isNear({ start, end: start })),
  ];
  return {
    told:
      events.length > 0
        ? events.slice(0, EVENTS_TOLD).map((part) => ({ label: part.label, lasts: lastsOf(part) }))
        : runs.filter(isNear).slice(0, RUNS_TOLD),
    stretch: stretches.find(({ start, end }) => start <= at && at <= end)?.label,
  };
}

const lastsOf = ({ start, end }: TrackPart) =>
  end - start >= SHORTEST_TOLD_MS ? `${((end - start) / 1000).toFixed(1)} s` : undefined;
