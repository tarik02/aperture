import type { Session } from "@aperture-browser/session-client";
import {
  SessionProvider as SharedSessionProvider,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import { createContext, type ReactNode, use, useMemo } from "react";
import type { KeptSessionState } from "./hooks.ts";
import type { NativePlatform } from "./platform.ts";

interface Around {
  readonly platform: NativePlatform;
  readonly kept: KeptSessionState | undefined;
}

const AroundContext = createContext<Around | null>(null);

const useAround = (): Around => {
  const around = use(AroundContext);
  if (around === null) {
    throw new Error("The session's components are used outside a SessionProvider");
  }
  return around;
};

export interface SessionProviderProps {
  readonly session: Session;
  readonly platform: NativePlatform;
  /** What keeps the session connected, as `useKeptSession` does: it tells how that goes. */
  readonly kept?: KeptSessionState | undefined;
  /** Offered where the connection is closed; what `kept` has when left out. */
  readonly reconnect?: (() => void) | undefined;
  readonly children?: ReactNode;
}

export function SessionProvider({
  session,
  platform,
  kept,
  reconnect = kept?.reconnect,
  children,
}: SessionProviderProps) {
  const around = useMemo(() => ({ platform, kept }), [platform, kept]);
  return (
    <SharedSessionProvider reconnect={reconnect} session={session}>
      <AroundContext value={around}>{children}</AroundContext>
    </SharedSessionProvider>
  );
}

export const usePlatform = (): NativePlatform => useAround().platform;

export interface ShownConnection {
  /** `lost` is one that is not made again by itself, or was not the last time. */
  readonly state: "connecting" | "open" | "lost";
  readonly reason: string | undefined;
}

export const keptConnection = ({ state, reason }: KeptSessionState): ShownConnection => {
  if (state === "open") {
    return { state, reason: undefined };
  }
  return { state: state === "ended" || reason !== undefined ? "lost" : "connecting", reason };
};

export function useShownConnection(): ShownConnection {
  const { kept } = useAround();
  const { connection } = useSessionSnapshot();
  if (kept !== undefined) {
    return keptConnection(kept);
  }
  return {
    state: connection.state === "closed" ? "lost" : connection.state,
    reason: connection.reason,
  };
}
