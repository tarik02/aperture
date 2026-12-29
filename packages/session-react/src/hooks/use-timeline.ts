import { useState } from "react";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import type { Recording } from "@aperture-browser/session-client";
import { useFork } from "@aperture-browser/ui/hooks/use-effect";
import { useSession } from "@aperture-browser/workbench-core";

/** A stretch of the raw video the edit kept, and how much faster it plays there. */
export interface TimelinePiece {
  readonly raw_start_ms: number;
  readonly raw_end_ms: number;
  readonly speed: number;
  readonly edited_start_ms: number;
}

/** Something that happened while the recording ran, in the raw video's time and the edit's. */
export interface TimelineEvent {
  /** `call` for a tool of the automation, `press`, `move`, `wheel`, `caption` and so on. */
  readonly kind: string;
  readonly at_ms: number;
  readonly end_ms: number;
  readonly edited_at_ms: number;
  readonly edited_end_ms: number;
  readonly [field: string]: unknown;
}

/** A recording's timeline, as the session writes it next to the edit. */
export interface RecordingTimeline {
  readonly duration_ms: number;
  readonly edited_duration_ms: number;
  /** The video's size in pixels. */
  readonly width: number;
  readonly height: number;
  readonly map: readonly TimelinePiece[];
  readonly events: readonly TimelineEvent[];
  readonly events_dropped: number;
}

const RawTimelineSchema = Schema.Struct({
  duration_ms: Schema.Number,
  map: Schema.Array(Schema.Unknown),
  events: Schema.Array(Schema.Unknown),
});

const isTimeline = (value: unknown): value is RecordingTimeline =>
  Schema.is(RawTimelineSchema)(value);

/** The timeline of a recording whose edit is made; none before, and where there is no edit. */
export function useRecordingTimeline(
  recording: Recording | undefined,
): RecordingTimeline | undefined {
  const session = useSession();
  const file = recording?.edit?.timeline ?? undefined;
  // An edit that was made again has the file of the one before.
  const made = recording?.edit?.made_at_ms ?? 0;
  const [read, setRead] = useState<
    { file: string; made: number; timeline: RecordingTimeline } | undefined
  >();

  useFork(() => {
    if (file === undefined) {
      return undefined;
    }
    return HttpClient.get(session.fileUrl(file)).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((answer) => answer.json),
      Effect.tap((timeline) =>
        Effect.sync(() => {
          if (isTimeline(timeline)) {
            setRead({ file, made, timeline });
          }
        }),
      ),
      // Shown without a timeline.
      Effect.ignore,
    );
  }, [session, file, made]);

  return read?.file === file && read?.made === made ? read?.timeline : undefined;
}
