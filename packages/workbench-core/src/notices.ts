import { createContext, useContext } from "react";
import { SessionError } from "@aperture-browser/session-client";

export interface NoticeAction {
  readonly label: string;
  readonly act: () => void;
}

export interface Notice {
  readonly kind: "news" | "done" | "failed" | "underway";
  readonly message: string;
  readonly description?: string | undefined;
  readonly action?: NoticeAction | undefined;
  readonly lasts?: number | undefined;
}

export interface Notices {
  readonly tell: (notice: Notice, id?: string) => void;
  readonly dismiss: (id: string) => void;
}

export interface WorkbenchHost {
  readonly notices: Notices;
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
