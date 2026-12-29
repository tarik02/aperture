import { toast } from "sonner";
import type { Session } from "@aperture-browser/session-client";
import { failureText, type Notices } from "@aperture-browser/workbench-core";

export { failureText };

export interface SessionNotice {
  readonly level: "info" | "error";
  readonly message: string;
  readonly description?: string | undefined;
}

export function showNotice({ level, message, description }: SessionNotice): void {
  toasts.tell({ kind: level === "error" ? "failed" : "done", message, description });
}

/** The workbench's notices as this page's toasts. */
export const toasts: Notices = {
  tell: ({ kind, message, description, action, lasts }, id) => {
    const options = {
      ...(id === undefined ? {} : { id }),
      ...(description === undefined ? {} : { description }),
      ...(lasts === undefined ? {} : { duration: lasts }),
      ...(action === undefined ? {} : { action: { label: action.label, onClick: action.act } }),
    };
    switch (kind) {
      case "news": {
        toast(message, options);
        break;
      }
      case "done": {
        toast.success(message, options);
        break;
      }
      case "failed": {
        toast.error(message, options);
        break;
      }
      case "underway": {
        toast.loading(message, options);
        break;
      }
    }
  },
  dismiss: (id) => {
    toast.dismiss(id);
  },
};

/**
 * Copies text to this browser's clipboard from a click, and tells how it went. A page may
 * always copy text from a click, so a failure is worth a notice.
 */
export function copyTextHere(session: Session, text: string, copied: string): void {
  session.copyHere([{ type: "text/plain", data: new TextEncoder().encode(text) }]).then(
    (written) => {
      showNotice(
        written
          ? { level: "info", message: copied }
          : { level: "error", message: "This browser did not take the copy" },
      );
    },
    () => showNotice({ level: "error", message: "This browser did not take the copy" }),
  );
}

/** Pastes this browser's clipboard into the session, and tells when there was nothing to. */
export function pasteHere(session: Session): void {
  const nothing = (description?: string) =>
    showNotice({ level: "error", message: "Nothing was pasted", description });
  session.paste().then(
    (pasted) => {
      if (!pasted) {
        nothing(
          "This browser's clipboard is empty or may not be read by the page. Paste with the keyboard instead.",
        );
      }
    },
    () => nothing(),
  );
}
