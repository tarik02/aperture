import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  connect,
  type ConnectOptions,
  type HeldTab,
  type Member,
  type Role,
  type Session,
  type Snapshot,
  type Target,
} from "@aperture-browser/session-client";

/** How long a hidden tab stays connected before disconnecting to free presence and video. */
const HIDDEN_DISCONNECT_MS = 30_000;

export type PauseReason = "hidden" | "offline";

export interface SessionConnection {
  /** None until the page has mounted, while paused, and between two connections. */
  readonly session: Session | null;
  /** Why the connection is paused instead of open, if it is. */
  readonly paused: PauseReason | null;
  /** Ends the connection there is and makes a new one: a closed connection does not come back. */
  readonly reconnect: () => void;
}

export interface ConnectedSessionOptions extends ConnectOptions {
  /** Hears of the session's client when it connects, and of none when it closes. */
  readonly onSession?: ((session: Session | null) => void) | undefined;
}

/**
 * Connects to a session for as long as the component is mounted. Another address, name or
 * first way of the picture makes another connection; another first tab is the one a
 * connection made after it starts with.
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
  const [paused, setPaused] = useState<PauseReason | null>(() =>
    typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : null,
  );
  const [attempt, setAttempt] = useState(0);
  const firstTab = useRef(tab);
  firstTab.current = tab;
  const currentSession = useRef<Session | null>(null);
  const pausedRef = useRef<PauseReason | null>(paused);
  pausedRef.current = paused;
  const notifySession = useEffectEvent((connected: Session | null) => onSession?.(connected));

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
    let hiddenAt: number | null = document.visibilityState === "hidden" ? Date.now() : null;

    const clearHiddenTimer = () => {
      if (hiddenTimer !== undefined) {
        clearTimeout(hiddenTimer);
        hiddenTimer = undefined;
      }
    };

    const setPause = (next: PauseReason | null) => {
      if (pausedRef.current === next) {
        return;
      }
      pausedRef.current = next;
      setPaused(next);
    };

    // Keep server-initiated closes with a reason (suspended, revoked, expired) visible
    // rather than silently reconnecting over them.
    const closedByServer = () => {
      const connection = currentSession.current?.getSnapshot().connection;
      return connection?.state === "closed" && connection.reason !== undefined;
    };

    const scheduleHiddenDisconnect = () => {
      clearHiddenTimer();
      hiddenAt ??= Date.now();
      hiddenTimer = setTimeout(() => {
        hiddenTimer = undefined;
        if (document.visibilityState === "hidden" && !closedByServer()) {
          setPause(pausedRef.current ?? "hidden");
        }
      }, HIDDEN_DISCONNECT_MS);
    };

    const resumeIfActive = (forced = false) => {
      if (document.visibilityState === "hidden") {
        return;
      }
      if (navigator.onLine === false) {
        if (!closedByServer()) {
          setPause("offline");
        }
        return;
      }
      const hiddenFor = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      clearHiddenTimer();
      if (pausedRef.current !== null) {
        setPause(null);
        return;
      }
      // If the OS froze timers in the background past the threshold, or the socket
      // dropped without a server reason while hidden/offline, start a fresh connection.
      const connection = currentSession.current?.getSnapshot().connection;
      const droppedSilently = connection?.state === "closed" && connection.reason === undefined;
      if ((forced || droppedSilently || hiddenFor >= HIDDEN_DISCONNECT_MS) && !closedByServer()) {
        setAttempt((count) => count + 1);
      }
    };

    if (document.visibilityState === "hidden" && navigator.onLine !== false) {
      scheduleHiddenDisconnect();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (navigator.onLine !== false) {
          scheduleHiddenDisconnect();
        }
      } else {
        resumeIfActive();
      }
    };
    const pauseHiddenNow = () => {
      clearHiddenTimer();
      hiddenAt = Date.now();
      if (!closedByServer()) {
        setPause(pausedRef.current ?? "hidden");
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      resumeIfActive(event.persisted);
    };
    const onResume = () => {
      resumeIfActive();
    };
    const onOffline = () => {
      clearHiddenTimer();
      if (!closedByServer()) {
        setPause("offline");
      }
    };
    const onOnline = () => {
      if (document.visibilityState === "hidden") {
        if (pausedRef.current === "offline") {
          setPause("hidden");
        } else {
          scheduleHiddenDisconnect();
        }
      } else {
        resumeIfActive();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    document.addEventListener("freeze", pauseHiddenNow);
    document.addEventListener("resume", onResume);
    window.addEventListener("pagehide", pauseHiddenNow);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      clearHiddenTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("freeze", pauseHiddenNow);
      document.removeEventListener("resume", onResume);
      window.removeEventListener("pagehide", pauseHiddenNow);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    if (paused !== null) {
      currentSession.current = null;
      setSession(null);
      notifySession(null);
      return;
    }
    const connected = connect({ url, token, name, pixels, tab: firstTab.current });
    currentSession.current = connected;
    setSession(connected);
    notifySession(connected);
    return () => {
      currentSession.current = null;
      setSession(null);
      notifySession(null);
      connected.close();
    };
  }, [url, token, name, pixels, attempt, paused]);

  return useMemo(
    () => ({
      session,
      paused,
      reconnect: () => {
        pausedRef.current = null;
        setPaused(null);
        setAttempt((current) => current + 1);
      },
    }),
    [session, paused],
  );
}

interface SessionContextValue {
  readonly session: Session;
  readonly reconnect: (() => void) | undefined;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export interface SessionProviderProps {
  readonly session: Session;
  /** Offered where the connection is closed, when there is a way to make another. */
  readonly reconnect?: (() => void) | undefined;
  readonly children?: ReactNode;
}

export function SessionProvider({ session, reconnect, children }: SessionProviderProps) {
  const value = useMemo(() => ({ session, reconnect }), [session, reconnect]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

function useSessionContext(): SessionContextValue {
  const value = useContext(SessionContext);
  if (value === null) {
    throw new Error("The session's components are used outside a SessionProvider");
  }
  return value;
}

export function useSession(): Session {
  return useSessionContext().session;
}

export function useReconnect(): (() => void) | undefined {
  return useSessionContext().reconnect;
}

export function useSessionSnapshot(): Snapshot {
  const session = useSession();
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}

/** The target that is watched. */
export function useWatchedTarget(): Target | undefined {
  const snapshot = useSessionSnapshot();
  return snapshot.targets.find((target) => target.tab === snapshot.selected);
}

export type LeaseState =
  /** The role lets this member watch only. */
  | "view-only"
  /** Nobody holds the watched tab: whoever gives it input holds it. */
  | "free"
  | "yours"
  /** This member holds the tab and another asks for it. */
  | "asked-of-you"
  | "theirs"
  /** Another holds the tab and this member has asked for it. */
  | "you-asked"
  /** Another holds the tab and a third member has asked for it. */
  | "theirs-asked";

export interface Lease {
  readonly state: LeaseState;
  /** The member this client is, once the session told. */
  readonly you: Member | undefined;
  readonly role: Role | undefined;
  /** Whether this member's role lets it give input and change the session's tabs. */
  readonly givesInput: boolean;
  readonly held: HeldTab | undefined;
  readonly holder: Member | undefined;
  readonly asker: Member | undefined;
}

/** Who holds the lease of the watched tab, and what this member may do about it. */
export function useLease(): Lease {
  const snapshot = useSessionSnapshot();
  const { presence } = snapshot;
  const watched = snapshot.targets.find((target) => target.tab === snapshot.selected);
  const you = presence?.members.find((member) => member.id === presence.you);
  const held = presence?.held.find((one) => one.tab === watched?.tab);
  const holder = presence?.members.find((member) => member.id === held?.holder);
  const asker = presence?.members.find((member) => member.id === held?.askedBy);
  const role = you?.role;
  // A member whose role the session has not told yet is not held back: the session refuses
  // what the role does not allow.
  const givesInput = role !== "view";

  let state: LeaseState = "free";
  if (!givesInput) {
    state = "view-only";
  } else if (held === undefined || presence === undefined) {
    state = "free";
  } else if (held.holder === presence.you) {
    state = held.askedBy === undefined ? "yours" : "asked-of-you";
  } else if (held.askedBy === presence.you) {
    state = "you-asked";
  } else {
    state = held.askedBy === undefined ? "theirs" : "theirs-asked";
  }

  return { state, you, role, givesInput, held, holder, asker };
}
