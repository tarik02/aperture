import type { Failure } from "@aperture-browser/session-client";
import { useStream } from "@aperture-browser/ui/hooks/use-effect";
import { useNotices } from "../notices.ts";
import { useSession } from "../session.tsx";

const NOT_DONE: Readonly<Record<NonNullable<Failure["asked"]>, string>> = {
  go: "The page did not open",
  close: "The tab was not closed",
  moveTab: "The tab was not moved",
  copyPicture: "The picture was not copied",
  chooseFiles: "The page did not get the files",
  follow: "That member is not followed",
  setMode: "The tab is shown as it was",
  setAutoClose: "The tab closes as it would have",
};

/** Tells what this member asked for and the session did not do. */
export function useFailureNotices() {
  const session = useSession();
  const notices = useNotices();

  useStream(
    () => session.effect.failures,
    (failure) =>
      notices.tell({
        kind: "failed",
        message:
          failure.asked === undefined ? "The session did not do that" : NOT_DONE[failure.asked],
        description: failure.reason,
      }),
    [session],
  );
}
