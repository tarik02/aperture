import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { connect, type Session } from "./connect.ts";
import { SessionError } from "./errors.ts";
import type { ConnectOptions } from "./session.ts";

/** What lets a client into a session, as a ticket of the control plane does. */
export interface Admission {
  /** The session's base, as `ConnectOptions.url`. */
  readonly url: string;
  readonly token?: string | undefined;
}

export interface KeepOptions extends Omit<ConnectOptions, "url" | "token"> {
  /**
   * Asks for what lets this client in, anew for every connection: a ticket runs out, and a
   * session that moved to another node is at another address.
   */
  readonly admit: () => Promise<Admission>;
}

export interface KeptSnapshot {
  /** The last connection there was, also once it is closed, until there is another. */
  readonly session: Session | undefined;
  /**
   * `waiting` is between two tries, `paused` as it was asked to be. `ended` is a connection
   * the session closed and said why: it is made again only when that is asked for.
   */
  readonly state: "connecting" | "open" | "waiting" | "paused" | "ended";
  /** Why there is no connection, as far as somebody said. */
  readonly reason: string | undefined;
}

export interface KeptSession {
  /** Referentially stable until something changes. */
  readonly getSnapshot: () => KeptSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Connects anew at once, whatever became of the last connection. */
  readonly reconnect: () => void;
  /** Ends the connection for as long as nobody is there to look, as in the background. */
  readonly pause: () => void;
  readonly close: () => void;
}

/** The first wait after a try that failed, and the longest: each is twice the one before. */
const WAIT_MS = 500;
const WAIT_MOST_MS = 30_000;

/** How a connection was, once it is over. */
interface Ended {
  /** It was open for a while. */
  readonly worked: boolean;
  /** Why the session closed it, when the session said so. */
  readonly reason: string | undefined;
}

/** Waits until the connection is over, and tells how it was. */
const ended = (session: Session, opened: () => void) =>
  Effect.callback<Ended>((resume) => {
    let worked = false;
    const look = () => {
      const { connection } = session.getSnapshot();
      if (connection.state === "open" && !worked) {
        worked = true;
        opened();
      }
      if (connection.state === "closed") {
        resume(Effect.succeed({ worked, reason: connection.reason }));
      }
    };
    const unsubscribe = session.subscribe(look);
    look();
    return Effect.sync(unsubscribe);
  });

/**
 * Keeps a session connected: a connection that is lost is made again, with another
 * admission and at the tab that was watched, until it is closed.
 */
export const keepConnected = ({ admit, ...options }: KeepOptions): KeptSession => {
  let kept: KeptSnapshot = { session: undefined, state: "connecting", reason: undefined };
  let tab = options.tab;
  let running: Fiber.Fiber<void> | undefined;
  const listeners = new Set<() => void>();
  const tell = (change: Partial<KeptSnapshot>) => {
    kept = { ...kept, ...change };
    for (const listener of listeners) {
      listener();
    }
  };

  const connection = Effect.fnUntraced(function* () {
    const admission = yield* Effect.tryPromise({
      try: admit,
      catch: (cause) =>
        new SessionError({
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
    const session = yield* Effect.acquireRelease(
      Effect.sync(() => connect({ ...options, ...admission, tab })),
      (made) =>
        Effect.sync(() => {
          tab = made.getSnapshot().selected ?? tab;
          made.close();
        }),
    );
    tell({ session });
    return yield* ended(session, () => tell({ state: "open", reason: undefined }));
  }, Effect.scoped);

  const keep = Effect.fn("keepConnected")(function* () {
    let wait = WAIT_MS;
    while (true) {
      tell({ state: "connecting" });
      const { worked, reason } = yield* connection().pipe(
        // Nobody was let in this time, which the next try may change.
        Effect.catchTag("SessionError", ({ message }) =>
          Effect.sync((): Ended => {
            tell({ reason: message });
            return { worked: false, reason: undefined };
          }),
        ),
      );
      if (reason !== undefined) {
        tell({ state: "ended", reason });
        return;
      }
      wait = worked ? WAIT_MS : wait;
      tell({ state: "waiting" });
      yield* Effect.sleep(wait);
      wait = Math.min(wait * 2, WAIT_MOST_MS);
    }
  });

  const stop = () => {
    const before = running;
    running = undefined;
    if (before !== undefined) {
      Effect.runFork(Fiber.interrupt(before));
    }
  };
  const start = () => {
    stop();
    running = Effect.runFork(keep());
  };
  start();

  return {
    getSnapshot: () => kept,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reconnect: start,
    pause: () => {
      stop();
      tell({ state: "paused", reason: undefined });
    },
    close: () => {
      listeners.clear();
      stop();
    },
  };
};
