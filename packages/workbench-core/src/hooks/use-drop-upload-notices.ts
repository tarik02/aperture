import { useStream } from "@aperture-browser/ui/hooks/use-effect";
import { countedFiles, percent } from "../files.ts";
import { failureText, useNotices } from "../notices.ts";
import { useSession } from "../session.tsx";

/** Tells how files that were dropped or pasted onto the page get into the session. */
export function useDropUploadNotices() {
  const session = useSession();
  const notices = useNotices();

  useStream(
    () => session.effect.dropUploads,
    (event) => {
      const id = `aperture-drop-upload-${event.id}`;
      const [first = "File"] = event.files;
      const label = event.files.length === 1 ? first : countedFiles(event.files.length);
      switch (event.state) {
        case "uploading": {
          const { cancel, escToCancel, loaded, total } = event;
          notices.tell(
            {
              kind: "underway",
              message:
                total > 0 ? `Uploading ${label}… ${percent(loaded, total)}` : `Uploading ${label}…`,
              description: escToCancel === true ? "Press Esc to cancel" : undefined,
              action: cancel && { label: "Cancel", act: cancel },
            },
            id,
          );
          break;
        }
        case "done":
        case "cancelled": {
          notices.dismiss(id);
          break;
        }
        case "failed": {
          notices.tell(
            {
              kind: "failed",
              message: `${label} could not be dropped`,
              description: failureText(event.cause),
            },
            id,
          );
          break;
        }
      }
    },
    [session, notices],
  );
}
