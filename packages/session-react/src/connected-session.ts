import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { connect, type ConnectOptions, type Session } from "@aperture-browser/session-client";
import { useStream } from "@aperture-browser/ui/hooks/use-effect";
import { pageActivity } from "@aperture-browser/ui/hooks/use-page-lifecycle";

import { useRestingSessions } from "./resting.tsx";

/** How long a hidden tab stays connected before disconnecting to free presence and video. */
const HIDDEN_DISCONNECT_AFTER = "30 seconds";

/**
 * Why a connection is paused: nobody looks at the page. A browser that says it is `offline`
 * pauses nothing any more, and that reason is not given.
 */
export type PauseReason = "hidden" | "offline";

export interface SessionConnection {
  /** None until the page has mounted, while paused, and between two connections. */
  readonly session: Session | null;
  /** Why the connection is paused instead of open, if it is. */
  readonly paused: PauseReason | null;
  /** Ends the connection there is and makes a new one: a closed connection does not come back. */
  readonly reconnect: () => void;
}

export interface ConnectedSessionOptions extends Omit<ConnectOptions, "platform"> {
  /** Hears of the session's client when it connects, and of none when it closes. */
  readonly onSession?: ((session: Session | null) => void) | undefined;
}

/**
 * Connects to a session for as long as the component is mounted, and for a few minutes more
 * within `RestingSessions`. Another address, name or first way of the picture makes another
 * connection; another first tab is the one a connection made after it starts with.
 */
export function useConnectedSession({
  url,
  token,
  name,
  pixels,
  tab,
  onSession,
}: ConnectedSessionOptions): SessionConnection {
  const [session, setSession] = useState<Session | null>(null);
  const [paused, setPaused] = useState<PauseReason | null>(null);
  const [attempt, setAttempt] = useState(0);
  const resting = useRestingSessions();
  const firstTab = useRef(tab);
  firstTab.current = tab;
  // What the page is at as a connection is given up: one it paused, or makes anew, ends.
  const now = useRef({ paused, attempt });
  now.current = { paused, attempt };
  const notifySession = useEffectEvent((connected: Session | null) => onSession?.(connected));

  useStream(
    () => pageActivity(HIDDEN_DISCONNECT_AFTER),
    (activity) => {
      // Keep server-initiated closes with a reason (suspended, revoked, expired) visible
      // rather than pausing or silently reconnecting over them.
      const connection = session?.getSnapshot().connection;
      if (connection?.state === "closed" && connection.reason !== undefined) {
        return;
      }
      if (activity._tag === "Paused") {
        setPaused("hidden");
        return;
      }
      if (paused !== null) {
        setPaused(null);
        return;
      }
      if (activity.stale || connection?.state === "closed") {
        setAttempt((count) => count + 1);
      }
    },
    [],
  );

  useEffect(() => {
    if (paused !== null) {
      setSession(null);
      notifySession(null);
      return;
    }
    const key = JSON.stringify([url, token, name, pixels]);
    const connected =
      resting?.take(key, firstTab.current) ??
      connect({ url, token, name, pixels, tab: firstTab.current });
    setSession(connected);
    notifySession(connected);
    return () => {
      setSession(null);
      notifySession(null);
      const isLeft = now.current.paused === null && now.current.attempt === attempt;
      if (resting !== undefined && isLeft) {
        resting.keep(key, connected);
      } else {
        connected.close();
      }
    };
  }, [url, token, name, pixels, attempt, paused, resting]);

  return useMemo(
    () => ({
      session,
      paused,
      reconnect: () => {
        setPaused(null);
        setAttempt((current) => current + 1);
      },
    }),
    [session, paused],
  );
}
