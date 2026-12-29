import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { Target } from "@aperture-browser/session-client";
import type { WorkbenchContribution } from "./contributions.ts";
import {
  resolveSessionFeatures,
  type ResolvedSessionFeatures,
  type SessionFeatures,
} from "./features.ts";
import { useDropUploadNotices } from "./hooks/use-drop-upload-notices.ts";
import { useFailureNotices } from "./hooks/use-failure-notices.ts";
import { useRememberedFit } from "./hooks/use-fit.ts";
import { usePageModeNotices } from "./hooks/use-page-mode-notices.ts";
import { useRecordingNotices } from "./hooks/use-recording-notices.ts";
import { type RecordingsControl, useRecordings } from "./hooks/use-recordings.ts";
import { type WorkbenchHost, WorkbenchHostContext } from "./notices.ts";
import { useSession, useSessionSnapshot, useWatchedTarget } from "./session.tsx";

export type ApertureTheme = "light" | "dark" | "system";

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

/** What the parts of a workbench share, wherever it is shown. */
export interface WorkbenchState {
  readonly features: ResolvedSessionFeatures;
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
  readonly appearance: Appearance | undefined;
  readonly targetFaviconUrl: (target: Target) => string | undefined;
}

const WorkbenchContext = createContext<WorkbenchState | null>(null);

export interface WorkbenchProviderProps {
  readonly features?: SessionFeatures | undefined;
  /** What the workbench's slots show; see `workbenchContributions` for its own. */
  readonly contributions: readonly WorkbenchContribution[];
  /**
   * Whether targets take the size of this window unless the person switched that off.
   * False leaves them the size they have until the person chooses another.
   */
  readonly fit?: boolean | undefined;
  /** Lets the browser menu change the theme. */
  readonly appearance?: Appearance | undefined;
  /**
   * A tab's icon, in place of the one the session fetches for its page. The session's
   * own browser asks the page's site for it, which is told nothing of who watches.
   */
  readonly targetFaviconUrl?: ((target: Target) => string | undefined) | undefined;
  readonly children?: ReactNode;
}

export interface WorkbenchStateProviderProps extends WorkbenchProviderProps {
  readonly host: WorkbenchHost;
}

export function WorkbenchStateProvider({ host, ...props }: WorkbenchStateProviderProps) {
  return (
    <WorkbenchHostContext.Provider value={host}>
      <StateProvider {...props} />
    </WorkbenchHostContext.Provider>
  );
}

function StateProvider({
  features: given,
  contributions,
  fit = true,
  appearance,
  targetFaviconUrl,
  children,
}: WorkbenchProviderProps) {
  const offered = useSessionSnapshot().features;
  const features = useMemo(() => resolveSessionFeatures(given, offered), [given, offered]);
  const recordings = useRecordings(features.recordings);
  useFailureNotices();
  useDropUploadNotices();
  useRecordingNotices(recordings);
  usePageModeNotices();
  useRememberedFit(fit);

  const session = useSession();
  const faviconUrl = targetFaviconUrl ?? session.faviconUrl;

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

  const value = useMemo(
    () => ({
      features,
      recordings,
      contributions,
      viewed,
      view,
      devtools,
      inspectors,
      setDevtools,
      drawing,
      setDrawing,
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
      appearance,
      faviconUrl,
    ],
  );
  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>;
}

export function useWorkbenchState(): WorkbenchState {
  const value = useContext(WorkbenchContext);
  if (value === null) {
    throw new Error("The workbench's parts are used outside a WorkbenchProvider");
  }
  return value;
}
