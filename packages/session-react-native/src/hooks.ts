import {
  type Admission,
  keepConnected,
  type KeptSession,
  type KeptSnapshot,
  type Session,
  type Snapshot,
} from "@aperture-browser/session-client";
import { useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { type NativePlatform, TOUCHED, urlOf } from "./platform.ts";

export interface KeptSessionOptions {
  readonly platform: NativePlatform;
  /**
   * Asks for what lets this client into the session, for every connection anew: a ticket
   * runs out, and the session may be somewhere else by then.
   */
  readonly admit: () => Promise<Admission>;
  /** The person's display name. */
  readonly name?: string | undefined;
  /** The tab to watch first; the one watched last in the session when left out. */
  readonly tab?: number | undefined;
}

export interface KeptSessionState extends KeptSnapshot {
  readonly reconnect: () => void;
}

const BEGINNING: KeptSnapshot = { session: undefined, state: "connecting", reason: undefined };

/**
 * Keeps a session connected for as long as the component is mounted. A phone lets go of it
 * while the app is in the background, where the system stops its sockets anyway. Another
 * session is another component: key it by the session.
 */
export function useKeptSession({
  platform,
  admit,
  name,
  tab,
}: KeptSessionOptions): KeptSessionState {
  const [kept, setKept] = useState<KeptSession | undefined>(undefined);
  const make = useEffectEvent(() => keepConnected({ platform, admit: () => ask(), name, tab }));
  const ask = useEffectEvent(admit);

  useEffect(() => {
    const made = make();
    setKept(made);
    const watching = AppState.addEventListener("change", (state) => {
      if (!TOUCHED) {
        return;
      }
      const paused = made.getSnapshot().state === "paused";
      if (state === "background" && !paused) {
        made.pause();
      }
      if (state === "active" && paused) {
        made.reconnect();
      }
    });
    return () => {
      watching.remove();
      made.close();
    };
  }, []);

  const snapshot = useSyncExternalStore(
    kept?.subscribe ?? nothing,
    kept?.getSnapshot ?? beginning,
    beginning,
  );
  return useMemo(() => ({ ...snapshot, reconnect: () => kept?.reconnect() }), [snapshot, kept]);
}

const beginning = () => BEGINNING;
const nothing = () => () => {};

/** What a session tells, of one that is given: `useSessionSnapshot` is of the one around it. */
export function useSnapshotOf(session: Session): Snapshot {
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}

/** The address the session's video is shown by, while there is any. */
export function useVideoUrl(session: Session): string | undefined {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => session.onVideo((stream) => setUrl(urlOf(stream))), [session]);
  return url;
}
