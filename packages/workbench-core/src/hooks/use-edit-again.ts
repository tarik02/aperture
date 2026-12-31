import { useEffectCallback } from "@aperture-browser/ui/hooks/use-effect";
import type { Recording } from "@aperture-browser/session-client";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { useState } from "react";
import type { Act } from "../act.ts";
import { failureText, useNotices } from "../notices.ts";
import { editOptions, type EditSettings, editSettings } from "../recording-settings.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbenchState } from "../workbench.tsx";
import { recordingIsEdited } from "./use-recordings.ts";

export interface EditAgainControl {
  /** What the edit there is was made with, until something else is chosen. */
  readonly settings: EditSettings;
  readonly choose: (settings: EditSettings) => void;
  readonly isMaking: boolean;
  readonly make: Act;
}

/**
 * Makes the edit of a recording again, of the same raw video: it takes the place of the one
 * there is. None where the session makes no edits, or has no video to make one of.
 */
export function useEditAgain(recording: Recording): EditAgainControl | undefined {
  const session = useSession();
  const notices = useNotices();
  const { recordings } = useWorkbenchState();
  const { write } = useSessionSnapshot().features.recordings;
  const [chosen, choose] = useState<EditSettings | undefined>(undefined);
  const settings = chosen ?? editSettings(recording.edit?.options);
  const isMaking = recordingIsEdited(recording);
  const edit = useEffectCallback(
    () =>
      session.effect.recordings.edit(recording.id, editOptions(settings)).pipe(
        Effect.tap(() => Effect.sync(() => choose(undefined))),
        Effect.ensuring(Effect.sync(() => recordings.refresh())),
      ),
    {
      onError: (cause) =>
        notices.tell({
          kind: "failed",
          message: "The recording was not edited again",
          description: failureText(Cause.squash(cause)),
        }),
    },
  );
  if (recording.edit === null || recording.state !== "finished") {
    return undefined;
  }
  return {
    settings,
    choose,
    isMaking,
    make: isMaking || edit.pending || !write ? undefined : () => edit(),
  };
}
