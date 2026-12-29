import { createContext, useContext } from "react";
import { SessionError } from "@aperture-browser/session-client";

/** Something that can be done about what a notice says. */
export interface NoticeAction {
  readonly label: string;
  readonly act: () => void;
}

/** Something to tell the person. */
export interface Notice {
  /** `news` is neither good nor bad, and `underway` goes on for as long as it is told. */
  readonly kind: "news" | "done" | "failed" | "underway";
  readonly message: string;
  readonly description?: string | undefined;
  readonly action?: NoticeAction | undefined;
  /** For how many milliseconds; as long as others when left out. */
  readonly lasts?: number | undefined;
}

/** Tells notices, in the way of where the workbench is shown. */
export interface Notices {
  /** Tells one, in place of the one told as the same `id`. */
  readonly tell: (notice: Notice, id?: string) => void;
  readonly dismiss: (id: string) => void;
}

/** What the parts of a workbench take of where it is shown. */
export interface WorkbenchHost {
  readonly notices: Notices;
  /** Where to look for what was recorded, which not every workbench lists. */
  readonly kept: {
    readonly screenshot: string;
    readonly edit: string;
  };
}

export const WorkbenchHostContext = createContext<WorkbenchHost | null>(null);

export function useWorkbenchHost(): WorkbenchHost {
  const value = useContext(WorkbenchHostContext);
  if (value === null) {
    throw new Error("The workbench's parts are used outside a WorkbenchProvider");
  }
  return value;
}

export const useNotices = (): Notices => useWorkbenchHost().notices;

/** What a failed request to the session says, for a notice's second line. */
export function failureText(cause: unknown): string {
  if (cause instanceof SessionError) {
    return cause.status === 403 ? "Your role in the session does not allow this." : cause.message;
  }
  return cause instanceof Error ? cause.message : "The session could not be reached.";
}
