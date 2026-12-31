import {
  useWorkbenchState,
  type WorkbenchHost,
  type WorkbenchProviderProps,
  type WorkbenchState,
  WorkbenchStateProvider,
} from "@aperture-browser/workbench-core";
import {
  type ComponentRef,
  createContext,
  type RefObject,
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import type { TextInput } from "react-native";
import type { SessionPictureHandle } from "../session-picture.tsx";
import { type PortalStore, usePortalStore } from "../ui/portal.tsx";
import type { ViewRef } from "../ui/surface.tsx";
import { makeToasts, type ToastStore } from "../ui/toasts.ts";

interface Parts {
  readonly addressRef: RefObject<ComponentRef<typeof TextInput> | null>;
  readonly pictureRef: RefObject<SessionPictureHandle | null>;
  readonly stageRef: RefObject<ViewRef | null>;
  readonly toasts: ToastStore;
  readonly marks: PortalStore;
  readonly focusSession: () => void;
}

export interface Workbench extends WorkbenchState, Parts {}

const PartsContext = createContext<Parts | null>(null);

const KEPT: WorkbenchHost["kept"] = {
  screenshot: "It is in the recording menu and in the session's files.",
  edit: "It is in the recording menu, next to the raw recording.",
};

export function WorkbenchProvider({ children, ...props }: WorkbenchProviderProps) {
  const [toasts] = useState(makeToasts);
  const host = useMemo<WorkbenchHost>(() => ({ notices: toasts, kept: KEPT }), [toasts]);
  const marks = usePortalStore();
  const addressRef = useRef<ComponentRef<typeof TextInput>>(null);
  const pictureRef = useRef<SessionPictureHandle>(null);
  const stageRef = useRef<ViewRef>(null);
  const focusSession = useCallback(() => pictureRef.current?.focus(), []);
  const parts = useMemo(
    () => ({ addressRef, pictureRef, stageRef, toasts, marks, focusSession }),
    [toasts, marks, focusSession],
  );
  return (
    <WorkbenchStateProvider {...props} host={host}>
      <PartsContext value={parts}>{children}</PartsContext>
    </WorkbenchStateProvider>
  );
}

export function useWorkbench(): Workbench {
  const state = useWorkbenchState();
  const parts = use(PartsContext);
  if (parts === null) {
    throw new Error("The workbench's parts are used outside a WorkbenchProvider");
  }
  return useMemo(() => ({ ...state, ...parts }), [state, parts]);
}
