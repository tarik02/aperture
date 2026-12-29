import { useSession, useSessionSnapshot } from "@aperture-browser/workbench-core";
import { useEffect } from "react";
import { useWorkbench } from "./context.tsx";

const ALWAYS = Number.POSITIVE_INFINITY;

const PICTURE = "picture";

export function usePictureNotices() {
  const session = useSession();
  const { toasts } = useWorkbench();
  const { failure } = useSessionSnapshot().picture;

  useEffect(() => {
    if (failure === undefined) {
      toasts.dismiss(PICTURE);
      return;
    }
    toasts.tell(
      {
        kind: "failed",
        message: "No picture comes",
        description: `${failure}. It needs UDP to the session's node, which this network may not let through.`,
        lasts: ALWAYS,
        action: { label: "Try again", act: () => session.setPicture({ way: "video" }) },
      },
      PICTURE,
    );
  }, [session, toasts, failure]);
}
