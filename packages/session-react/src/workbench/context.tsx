import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { toast } from "sonner";
import type {
  ElementAnnotation,
  Recording,
  Session,
  Target,
} from "@aperture-browser/session-client";
import { useStream } from "@aperture-browser/ui/hooks/use-effect";
import {
  resolveSessionFeatures,
  type ResolvedSessionFeatures,
  type SessionFeatures,
} from "../features.ts";
import { useRememberedFit } from "../hooks/use-fit.ts";
import {
  recordingIsEdited,
  recordingRuns,
  useRecordings,
  type RecordingsControl,
} from "../hooks/use-recordings.ts";
import { failureText, showNotice } from "../notices.ts";
import { useSession, useSessionSnapshot, useWatchedTarget } from "../session.tsx";
import type { ApertureTheme } from "../ui-root.tsx";
import type { WorkbenchContribution } from "./contributions.ts";

/** The theme, where the embedding page lets the workbench's menu change it. */
export interface Appearance {
  readonly theme: ApertureTheme;
  readonly onThemeChange: (theme: ApertureTheme) => void;
}

export interface DevToolsState {
  readonly open: boolean;
  readonly dock: "bottom" | "right" | "left";
}

const CLOSED_DEVTOOLS: DevToolsState = { open: false, dock: "bottom" };

export interface Workbench {
  readonly features: ResolvedSessionFeatures;
  readonly addressRef: RefObject<HTMLInputElement | null>;
  readonly recordings: RecordingsControl;
  readonly contributions: readonly WorkbenchContribution[];
  /** The id of the recording or screenshot the gallery shows; none while it is closed. */
  readonly viewed: string | undefined;
  readonly view: (id: string | undefined) => void;
  /** This client's inspector state for the watched tab. */
  readonly devtools: DevToolsState;
  readonly inspectors: ReadonlyMap<string, DevToolsState>;
  readonly setDevtools: (state: DevToolsState) => void;
  /** Whether this member draws over the picture, which then takes no input from it. */
  readonly drawing: boolean;
  readonly setDrawing: (drawing: boolean) => void;
  readonly onAnnotate: OnAnnotate | undefined;
  readonly appearance: Appearance | undefined;
  readonly targetFaviconUrl: (target: Target) => string | undefined;
}

/** Takes the elements a person picked and what they wrote about them. */
export type OnAnnotate = (annotations: readonly ElementAnnotation[]) => void | Promise<void>;

const WorkbenchContext = createContext<Workbench | null>(null);

export interface WorkbenchProviderProps {
  readonly features?: SessionFeatures | undefined;
  /** What the workbench's slots show; see `workbenchContributions` for its own. */
  readonly contributions: readonly WorkbenchContribution[];
  /**
   * Whether targets take the size of this window unless the person switched that off.
   * False leaves them the size they have until the person chooses another.
   */
  readonly fit?: boolean | undefined;
  /**
   * Takes the elements a person picked in the page, with their notes. Without it they are
   * copied as text for an agent. Where it rejects, the person is told and may try again.
   */
  readonly onAnnotate?: OnAnnotate | undefined;
  /** Lets the browser menu change the theme. */
  readonly appearance?: Appearance | undefined;
  /**
   * A tab's icon, in place of the one the session fetches for its page. The session's
   * own browser asks the page's site for it, which is told nothing of who watches.
   */
  readonly targetFaviconUrl?: ((target: Target) => string | undefined) | undefined;
  readonly children?: ReactNode;
}

/**
 * What the parts of a workbench share: the session's recordings, what is shown, and what
 * is contributed to the slots. The parts work anywhere below it, in any arrangement.
 */
export function WorkbenchProvider({
  features: given,
  contributions,
  fit = true,
  onAnnotate,
  appearance,
  targetFaviconUrl,
  children,
}: WorkbenchProviderProps) {
  const offered = useSessionSnapshot().features;
  const features = useMemo(() => resolveSessionFeatures(given, offered), [given, offered]);
  const recordings = useRecordings(features.recordings);
  useClipboardNotices();
  useDropUploadNotices();
  useFailureNotices();
  useRecordingNotices(recordings);
  usePageModeNotices();
  useRememberedFit(fit);

  const session = useSession();
  const faviconUrl = targetFaviconUrl ?? session.faviconUrl;

  const addressRef = useRef<HTMLInputElement>(null);
  const [viewed, view] = useState<string | undefined>(undefined);
  const target = useWatchedTarget()?.id;
  const [inspectors, setInspectors] = useState<ReadonlyMap<string, DevToolsState>>(() => new Map());
  const devtools = (target === undefined ? undefined : inspectors.get(target)) ?? CLOSED_DEVTOOLS;
  const setDevtools = useCallback(
    (state: DevToolsState) => {
      if (target !== undefined) {
        setInspectors((current) => new Map(current).set(target, state));
      }
    },
    [target],
  );
  const [drawing, setDrawing] = useState(false);
  const endDrawing = useCallback(() => setDrawing(false), []);
  useEscapeEnds(drawing, endDrawing);
  useEscapeEnds(useSessionSnapshot().picking, session.stopPicking);

  const value = useMemo(
    () => ({
      features,
      addressRef,
      recordings,
      contributions,
      viewed,
      view,
      devtools,
      inspectors,
      setDevtools,
      drawing,
      setDrawing,
      onAnnotate,
      appearance,
      targetFaviconUrl: faviconUrl,
    }),
    [
      features,
      recordings,
      contributions,
      viewed,
      devtools,
      inspectors,
      setDevtools,
      drawing,
      onAnnotate,
      appearance,
      faviconUrl,
    ],
  );
  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>;
}

/**
 * Escape puts down what is used in place of input, as the pencil. It is heard before the
 * session's keyboard is, so the page gets none of it; a menu or dialog that is open keeps
 * its own Escape, and so does a note that is being written.
 */
function useEscapeEnds(active: boolean, end: () => void) {
  useHotkey(
    "Escape",
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(
          "[role=menu], [role=dialog], [role=listbox], textarea[aria-label^='Note on']",
        ) !== null
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      end();
    },
    {
      enabled: active,
      capture: true,
      // Taken only where it ends something, as above.
      preventDefault: false,
      stopPropagation: false,
      // The sidebar beside a session has Escape as well, while it is open.
      conflictBehavior: "allow",
    },
  );
}

export function useWorkbench(): Workbench {
  const value = useContext(WorkbenchContext);
  if (value === null) {
    throw new Error("The workbench's parts are used outside a WorkbenchProvider");
  }
  return value;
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

const NOT_DONE = {
  go: "The page did not open",
  close: "The tab was not closed",
  moveTab: "The tab was not moved",
  copyPicture: "The picture was not copied",
  chooseFiles: "The page did not get the files",
  follow: "That member is not followed",
  setMode: "The tab is shown as it was",
  setAutoClose: "The tab closes as it would have",
  pick: "No elements can be picked here",
} as const;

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

function useFailureNotices() {
  const session = useSession();

  useStream(
    () => session.effect.failures,
    (failure) => {
      showNotice({
        level: "error",
        message:
          failure.asked === undefined ? "The session did not do that" : NOT_DONE[failure.asked],
        description: failure.reason,
      });
    },
    [session],
  );
}

/**
 * A tab that goes by its holder is shown another way once this member holds it from
 * another kind of device, and the page it has stays as it loaded: a page that chose what
 * it looks like by the browser that asked for it is the other kind's until it loads again,
 * which a notice offers.
 */
function usePageModeNotices() {
  const session = useSession();
  const before = useRef<{ id: string; mobile: boolean; url: string } | undefined>(undefined);

  useStream(
    () => {
      before.current = undefined;
      return session.effect.changes;
    },
    (snapshot) => {
      const current = snapshot.targets.find((target) => target.tab === snapshot.selected);
      const was = before.current;
      if (current !== undefined && current.mobile === current.loadedMobile) {
        toast.dismiss("aperture-session-page-mode");
      }
      if (was?.id === current?.id && was?.mobile === current?.mobile) {
        return;
      }
      before.current =
        current === undefined
          ? undefined
          : { id: current.id, mobile: current.mobile, url: current.url };
      if (was !== undefined && current !== undefined && was.id !== current.id) {
        toast.dismiss("aperture-session-page-mode");
        return;
      }
      const holds =
        snapshot.presence?.held.some(
          (held) => held.tab === current?.tab && held.holder === snapshot.presence?.you,
        ) ?? false;
      if (
        current === undefined ||
        was === undefined ||
        was.id !== current.id ||
        current.mode !== "auto" ||
        current.mobile === current.loadedMobile ||
        !holds ||
        // Nothing of the web is there to load again.
        !/^https?:/u.test(was.url)
      ) {
        return;
      }
      toast(
        current.mobile
          ? "This tab is now shown as on a phone"
          : "This tab is now shown as on a desktop",
        {
          id: "aperture-session-page-mode",
          description: current.mobile
            ? "Reload it if the page still has its desktop layout."
            : "Reload it if the page still has its phone layout.",
          duration: 8000,
          action: { label: "Reload", onClick: () => session.go({ along: "reload" }) },
        },
      );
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

/** Tells when a recording ends and when its edit is made, whoever started it. */
function useRecordingNotices({ recordings }: RecordingsControl) {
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
        showNotice({
          level: "info",
          message: "Recording finished",
          description: recordingIsEdited(recording)
            ? "The raw recording is in the session's files. Its edit is being made."
            : "The raw recording is in the session's files.",
        });
      }
      if (recordingRuns(was) && recording.state === "failed") {
        showNotice({
          level: "error",
          message: "Recording failed",
          description: recording.failure ?? undefined,
        });
      }
      if (recordingIsEdited(was) && recording.edit?.state === "finished") {
        showNotice({
          level: "info",
          message: "Recording edit finished",
          description: "It is in the recording menu, next to the raw recording.",
        });
      }
      if (recordingIsEdited(was) && recording.edit?.state === "failed") {
        showNotice({
          level: "error",
          message: "Recording edit failed",
          description: recording.edit.failure ?? undefined,
        });
      }
    }
  }, [recordings]);
}
