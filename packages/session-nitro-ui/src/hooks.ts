import {
  type Admission,
  keepConnected,
  type KeptSession,
  type KeptSnapshot,
  type Platform,
  type Session,
  type Snapshot,
} from "@aperture-browser/session-client";
import { Application } from "nitro-ui-core";
import { useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore } from "react";
import type { Track } from "./native/Track.nitro.ts";
import { videoOf } from "./platform.ts";

export interface KeptSessionOptions {
  readonly platform: Platform;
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
const beginning = () => BEGINNING;
const nothing = () => () => {};

/**
 * Keeps a session connected for as long as the component is mounted, but for the time the app
 * is in the background, where the system stops its sockets anyway. Another session is another
 * component: key it by the session.
 */
export function useKeptSession({
  platform,
  admit,
  name,
  tab,
}: KeptSessionOptions): KeptSessionState {
  const [kept, setKept] = useState<KeptSession | undefined>(undefined);
  const ask = useEffectEvent(admit);
  const make = useEffectEvent(() => keepConnected({ platform, admit: () => ask(), name, tab }));

  useEffect(() => {
    const made = make();
    setKept(made);
    const watching = Application.addOnStateChangedListener((state) => {
      const keptState = made.getSnapshot().state;
      if (state === "background" && keptState !== "paused" && keptState !== "ended") {
        made.pause();
      }
      if (state === "active" && keptState === "paused") {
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

export function useSnapshotOf(session: Session): Snapshot {
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}

/** The watched tab's video, while there is any. */
export function useVideo(session: Session): Track | undefined {
  const [video, setVideo] = useState<Track | undefined>(undefined);
  useEffect(() => session.onVideo((stream) => setVideo(videoOf(stream))), [session]);
  return video;
}
