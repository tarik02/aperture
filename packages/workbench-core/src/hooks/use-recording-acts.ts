import type { Recording } from "@aperture-browser/session-client";
import type { Act } from "../act.ts";
import { failureText, useWorkbenchHost } from "../notices.ts";
import { editOptions, useRecordingSettings } from "../recording-settings.ts";
import { useSessionSnapshot, useWatchedTarget } from "../session.tsx";
import { useWorkbenchState } from "../workbench.tsx";
import { recordingRuns } from "./use-recordings.ts";

/** A recording that runs. */
export interface RunningRecording {
  readonly recording: Recording;
  /** What the tab it is of is called. */
  readonly name: string;
  readonly stop: Act;
}

export interface RecordingActs {
  /** This member's role lets it record at all. */
  readonly allowed: boolean;
  /** Starts a recording of the watched tab, unless one runs. */
  readonly record: Act;
  /** Takes a screenshot of the watched tab, which the session keeps in its files. */
  readonly takeScreenshot: Act;
  readonly running: readonly RunningRecording[];
}

/** What there is to do about the session's recordings, with what fails told as notices. */
export function useRecordingActs(): RecordingActs {
  const { recordings } = useWorkbenchState();
  const { connection, features, targets } = useSessionSnapshot();
  const { notices, kept } = useWorkbenchHost();
  const watched = useWatchedTarget();
  const [settings] = useRecordingSettings();
  const allowed = features.recordings.write;
  const running = recordings.recordings.filter(recordingRuns);

  const failed = (message: string) => (cause: unknown) =>
    notices.tell({ kind: "failed", message, description: failureText(cause) });
  const nameOf = (tab: number) => {
    const target = targets.find((one) => one.tab === tab);
    if (target === undefined) {
      return "A closed tab";
    }
    return target.title.trim() === "" ? target.url : target.title;
  };

  const tab = connection.state === "open" && allowed ? watched?.tab : undefined;
  const starts = tab !== undefined && !recordings.busy && running.every((one) => one.tab !== tab);
  return {
    allowed,
    record: starts
      ? () => {
          recordings
            .start({ tab, follow: settings.follow })
            .catch(failed("The recording did not start"));
        }
      : undefined,
    takeScreenshot:
      tab === undefined
        ? undefined
        : () => {
            recordings.takeScreenshot(tab).then(
              () =>
                notices.tell({
                  kind: "done",
                  message: "Screenshot taken",
                  description: kept.screenshot,
                }),
              failed("The screenshot was not taken"),
            );
          },
    running: running.map((recording) => ({
      recording,
      name: nameOf(recording.tab),
      // One press: the edit is made as was last chosen here, which the menu shows.
      stop:
        recordings.busy || !allowed
          ? undefined
          : () => {
              recordings
                .stop(recording.id, editOptions(settings))
                .catch(failed("The recording did not stop"));
            },
    })),
  };
}
