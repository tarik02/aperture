import type { Act } from "@aperture-browser/workbench-core";
import { useInputState, useNotices, useSession } from "@aperture-browser/workbench-core";
import { usePlatform } from "../session.tsx";
import { useWorkbench } from "./context.tsx";

export interface ClipboardActs {
  readonly copy: { readonly act: Act } | undefined;
  readonly paste: { readonly act: Act } | undefined;
  readonly copyText: (text: string, copied: string) => void;
}

export function useClipboardActs(): ClipboardActs {
  const session = useSession();
  const notices = useNotices();
  const { clipboard } = usePlatform();
  const { access } = useWorkbench().features;
  const { gives } = useInputState();

  const pasteHere = () => {
    const nothing = () =>
      notices.tell({
        kind: "failed",
        message: "Nothing was pasted",
        description: "The clipboard is empty, or this app may not read it.",
      });
    session.paste().then((pasted) => {
      if (!pasted) {
        nothing();
      }
    }, nothing);
  };
  const copyText = (text: string, copied: string) => {
    const refused = () =>
      notices.tell({ kind: "failed", message: "The clipboard did not take the copy" });
    session
      .copyHere([{ type: "text/plain", data: new TextEncoder().encode(text) }])
      .then((written) => {
        if (written) {
          notices.tell({ kind: "done", message: copied });
        } else {
          refused();
        }
      }, refused);
  };
  const goes = clipboard !== undefined;
  return {
    copy:
      goes && access.clipboard.read
        ? { act: gives ? () => session.copySelection() : undefined }
        : undefined,
    paste: goes && access.clipboard.write ? { act: gives ? pasteHere : undefined } : undefined,
    copyText,
  };
}
