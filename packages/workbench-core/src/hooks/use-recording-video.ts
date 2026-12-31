import type { Recording } from "@aperture-browser/session-client";
import { useMemo, useState } from "react";
import { useSession } from "../session.tsx";
import { type RecordingTrack, trackOf } from "../track.ts";
import { useRecordingTimeline } from "./use-timeline.ts";

export interface RecordingVideo {
  /** There is an edit to choose instead of the raw video. */
  readonly hasEdit: boolean;
  readonly isRaw: boolean;
  readonly setRaw: (isRaw: boolean) => void;
  readonly file: string;
  readonly url: string;
  readonly track: RecordingTrack;
  /** In seconds, as the timeline has it; without one the video alone knows. */
  readonly duration: number | undefined;
}

/** The video of a recording that is played: its edit, unless there is none or the raw one is chosen. */
export function useRecordingVideo(recording: Recording): RecordingVideo {
  const session = useSession();
  const timeline = useRecordingTimeline(recording);
  const [prefersRaw, setRaw] = useState(false);
  const edit = recording.edit?.state === "finished" ? recording.edit : undefined;
  const edited = edit?.file ?? undefined;
  const isRaw = prefersRaw || edited === undefined;
  const file = isRaw ? recording.file : edited;
  const made = isRaw ? undefined : (edit?.made_at_ms ?? undefined);
  const track = useMemo(() => trackOf(timeline, isRaw), [timeline, isRaw]);
  const lasts = isRaw ? timeline?.duration_ms : timeline?.edited_duration_ms;
  return {
    hasEdit: edited !== undefined,
    isRaw,
    setRaw,
    file,
    url: made === undefined ? session.fileUrl(file) : madeAt(session.fileUrl(file), made),
    track,
    duration: lasts === undefined ? undefined : lasts / 1000,
  };
}

/** An edit that was made again has the address of the one before, which a cache may still have. */
function madeAt(address: string, made: number): string {
  const url = new URL(address);
  url.searchParams.set("made", String(made));
  return url.toString();
}
