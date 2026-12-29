import { createContext, useContext, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { toast } from "sonner";
import type { Session } from "@aperture-browser/session-client";
import { useStream } from "@aperture-browser/ui/hooks/use-effect";
import {
  useSession,
  useWorkbenchState,
  type WorkbenchHost,
  type WorkbenchProviderProps,
  type WorkbenchState,
  WorkbenchStateProvider,
} from "@aperture-browser/workbench-core";
import { failureText, showNotice, toasts } from "../notices.ts";

export interface Workbench extends WorkbenchState {
  readonly addressRef: RefObject<HTMLInputElement | null>;
}

const AddressContext = createContext<Workbench["addressRef"] | null>(null);

const HOST: WorkbenchHost = {
  notices: toasts,
  kept: {
    screenshot: "It is in the recording menu and in the session's files.",
    edit: "It is in the recording menu, next to the raw recording.",
  },
};

/**
 * What the parts of a workbench share: the session's recordings, what is shown, and what
 * is contributed to the slots. The parts work anywhere below it, in any arrangement.
 */
export function WorkbenchProvider({ children, ...props }: WorkbenchProviderProps) {
  const addressRef = useRef<HTMLInputElement>(null);
  return (
    <WorkbenchStateProvider {...props} host={HOST}>
      <AddressContext.Provider value={addressRef}>
        <PageBehavior>{children}</PageBehavior>
      </AddressContext.Provider>
    </WorkbenchStateProvider>
  );
}

/** What a workbench does in a web page alone. */
function PageBehavior({ children }: { readonly children?: ReactNode }) {
  const { drawing, setDrawing } = useWorkbenchState();
  useClipboardNotices();
  useDropUploadNotices();
  useEscapeEndsDrawing(drawing, setDrawing);
  return children;
}

/**
 * Escape puts the pencil down. It is heard before the session's keyboard is, so the page
 * gets none of it; a menu or dialog that is open keeps its own Escape.
 */
function useEscapeEndsDrawing(drawing: boolean, setDrawing: (drawing: boolean) => void) {
  useHotkey(
    "Escape",
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[role=menu], [role=dialog], [role=listbox]") !== null
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setDrawing(false);
    },
    {
      enabled: drawing,
      capture: true,
      // Taken only where it puts the pencil down, as above.
      preventDefault: false,
      stopPropagation: false,
      // The sidebar beside a session has Escape as well, while it is open.
      conflictBehavior: "allow",
    },
  );
}

export function useWorkbench(): Workbench {
  const state = useWorkbenchState();
  const addressRef = useContext(AddressContext);
  if (addressRef === null) {
    throw new Error("The workbench's parts are used outside a WorkbenchProvider");
  }
  return useMemo(() => ({ ...state, addressRef }), [state, addressRef]);
}

/**
 * What the session copied goes to this browser's clipboard by itself where the browser
 * lets a page write to it at any time. Where it does not, a notice offers the click that
 * the browser wants.
 */
function useClipboardNotices() {
  const session = useSession();
  // Each is a notice of its own that takes the place of the one before: one that came
  // under the same name as a notice that is on its way out went out with it.
  const shown = useRef<string | number | undefined>(undefined);

  useStream(
    () => session.effect.clipboard,
    (event) => {
      if (event.written) {
        return;
      }
      const picture = !event.forms.some((form) => form.type.startsWith("text/"));
      if (shown.current !== undefined) {
        toast.dismiss(shown.current);
      }
      shown.current = toast("The session copied something", {
        description: picture
          ? "This browser did not take it. Open the picture to copy it by hand."
          : "This browser did not take it without a click.",
        duration: 15_000,
        action: {
          label: picture ? "Open" : "Copy",
          onClick: () => copyByHand(session, event.forms),
        },
      });
    },
    [session],
  );
}

function useDropUploadNotices() {
  const session = useSession();

  useStream(
    () => session.effect.dropUploads,
    (event) => {
      const toastId = `aperture-drop-upload-${event.id}`;
      const label =
        event.files.length === 1 ? (event.files[0] ?? "File") : `${event.files.length} files`;
      if (event.state === "uploading") {
        const pct =
          event.total > 0
            ? `${Math.min(100, Math.round((100 * event.loaded) / event.total))}%`
            : "";
        const labelText = pct === "" ? `Uploading ${label}…` : `Uploading ${label}… ${pct}`;
        toast.loading(labelText, {
          id: toastId,
          ...(event.escToCancel === true ? { description: "Press Esc to cancel" } : {}),
          ...(event.cancel === undefined
            ? {}
            : {
                action: {
                  label: "Cancel",
                  onClick: () => event.cancel?.(),
                },
              }),
        });
        return;
      }
      if (event.state === "done" || event.state === "cancelled") {
        toast.dismiss(toastId);
        return;
      }
      toast.error(`${label} could not be dropped`, {
        id: toastId,
        description: failureText(event.cause),
      });
    },
    [session],
  );
}

function copyByHand(session: Session, forms: Parameters<Session["copyHere"]>[0]) {
  const refused = () =>
    showNotice({ level: "error", message: "This browser did not take the copy" });
  session.copyHere(forms).then((written) => {
    if (written) {
      showNotice({ level: "info", message: "Copied" });
    } else {
      refused();
    }
  }, refused);
}
