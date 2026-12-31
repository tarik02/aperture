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
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { InputView } from "./native/InputView.nitro.ts";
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
      const isPaused = made.getSnapshot().state === "paused";
      if (state === "background" && !isPaused) {
        made.pause();
      }
      if (state === "active" && isPaused) {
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

/** A field that gets the focus that soon after a tap got it by that, and is typed into. */
const FIELD_AFTER_TAP_MS = 1500;
/** Between one field and the next there is none for a moment. */
const FIELD_LEFT_MS = 300;

/**
 * Brings up the keyboard as a tap gives a field of the page the focus, and has it go once the
 * page has none. Gives what is to be told of a finger that was lifted.
 */
export function useFieldKeyboard(keys: RefObject<InputView | null>, isTyping: boolean): () => void {
  const lifted = useRef(Number.NEGATIVE_INFINITY);
  const isForField = useRef(false);

  useEffect(() => {
    if (isTyping) {
      if (performance.now() - lifted.current < FIELD_AFTER_TAP_MS) {
        isForField.current = true;
        keys.current?.showKeyboard();
      }
      return undefined;
    }
    const leaving = setTimeout(() => {
      if (isForField.current) {
        isForField.current = false;
        keys.current?.hideKeyboard();
      }
    }, FIELD_LEFT_MS);
    return () => clearTimeout(leaving);
  }, [keys, isTyping]);

  return () => {
    lifted.current = performance.now();
  };
}
