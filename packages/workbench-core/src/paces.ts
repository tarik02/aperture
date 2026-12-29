import * as Cause from "effect/Cause";
import type { Pace } from "@aperture-browser/session-client";
import { useEffectCallback } from "@aperture-browser/ui/hooks/use-effect";
import { failureText, useNotices } from "./notices.ts";
import { useSession } from "./session.tsx";

export const PACES: readonly {
  readonly pace: Pace;
  readonly label: string;
  readonly detail: string;
}[] = [
  { pace: "instant", label: "Instant", detail: "The pointer jumps straight to each action." },
  { pace: "fast", label: "Fast", detail: "The pointer travels quickly enough to keep up with." },
  { pace: "slow", label: "Slow", detail: "Unhurried travel and longer pauses, for demos." },
];

/** Sets how the session's automation moves the pointer and types. */
export function useSetPace(): (pace: Pace) => void {
  const session = useSession();
  const notices = useNotices();
  return useEffectCallback((pace: Pace) => session.effect.pace.set(pace), {
    onError: (cause) =>
      notices.tell({
        kind: "failed",
        message: "The pace was not set",
        description: failureText(Cause.squash(cause)),
      }),
  });
}
