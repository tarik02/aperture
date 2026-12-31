import { useEffect, useRef } from "react";
import type { Recording } from "@aperture-browser/session-client";
import { useWorkbenchHost } from "../notices.ts";
import { recordingIsEdited, recordingRuns, type RecordingsControl } from "./use-recordings.ts";

/** Tells when a recording ends and when its edit is made, whoever started it. */
export function useRecordingNotices({ recordings }: RecordingsControl) {
  const { notices, kept } = useWorkbenchHost();
  const before = useRef<ReadonlyMap<string, Recording> | undefined>(undefined);

  useEffect(() => {
    const known = before.current;
    before.current = new Map(recordings.map((recording) => [recording.id, recording]));
    // The recordings there were when the page opened are no news.
    if (known === undefined) {
      return;
    }
    for (const recording of recordings) {
      const was = known.get(recording.id);
      if (was === undefined) {
        continue;
      }
      if (recordingRuns(was) && recording.state === "finished") {
        notices.tell({
          kind: "done",
          message: "Recording finished",
          description: recordingIsEdited(recording)
            ? "The raw recording is in the session's files. Its edit is being made."
            : "The raw recording is in the session's files.",
        });
      }
      if (recordingRuns(was) && recording.state === "failed") {
        notices.tell({
          kind: "failed",
          message: "Recording failed",
          description: recording.failure ?? undefined,
        });
      }
      if (recordingIsEdited(was) && recording.edit?.state === "finished") {
        notices.tell({ kind: "done", message: "Recording edit finished", description: kept.edit });
      }
      if (recordingIsEdited(was) && recording.edit?.state === "failed") {
        notices.tell({
          kind: "failed",
          message: "Recording edit failed",
          description: recording.edit.failure ?? undefined,
        });
      }
    }
  }, [recordings, notices, kept]);
}
