import type { Session } from "@aperture-browser/session-client";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

/** How many sessions stay connected after they were left. */
const RESTING_MOST = 3;
/**
 * How long one stays so. Its node takes a session with a connection for one in use: a
 * session that was left falls asleep this much later at most.
 */
const RESTS_FOR_MS = 5 * 60_000;

interface Resting {
  readonly session: Session;
  /** Lets it out of the resting ones, and leaves it connected. */
  readonly release: () => void;
}

const end = ({ session, release }: Resting) => {
  release();
  session.close();
};

const makeRestingSessions = () => {
  /** The sessions left last, the oldest first, by what they were connected with. */
  const resting = new Map<string, Resting>();
  let ended = false;

  /** Keeps a session that is left connected, at rest, for `take` to go on with. */
  const keep = (key: string, session: Session) => {
    const before = resting.get(key);
    if (before !== undefined) {
      end(before);
    }
    const { connection, features } = session.getSnapshot();
    if (ended || connection.state !== "open" || !features.rest) {
      session.close();
      return;
    }
    session.rest();
    const timer = setTimeout(() => end(one), RESTS_FOR_MS);
    const unsubscribe = session.subscribe(() => {
      if (session.getSnapshot().connection.state === "closed") {
        end(one);
      }
    });
    const one: Resting = {
      session,
      release: () => {
        clearTimeout(timer);
        unsubscribe();
        resting.delete(key);
      },
    };
    resting.set(key, one);
    const [oldest] = resting.values();
    if (resting.size > RESTING_MOST && oldest !== undefined) {
      end(oldest);
    }
  };

  /** The session left with the same address, woken; none where it rests no more. */
  const take = (key: string, tab: number | undefined): Session | undefined => {
    const found = resting.get(key);
    if (found === undefined) {
      return undefined;
    }
    found.release();
    found.session.wake(tab);
    return found.session;
  };

  /** Ends all of them once it is over, and whatever is left after that. */
  const start = () => {
    ended = false;
    return () => {
      ended = true;
      for (const one of resting.values()) {
        end(one);
      }
    };
  };

  return { keep, take, start };
};

const RestingContext = createContext<ReturnType<typeof makeRestingSessions> | undefined>(undefined);

/**
 * Leaves the sessions opened within it connected for a few minutes once they are left,
 * looking at nothing, so that coming back to one is at once. They are connected as whoever
 * opened them: give it a `key` that changes with who that is. It ends them as it goes.
 */
export function RestingSessions({ children }: { readonly children: ReactNode }) {
  const [sessions] = useState(makeRestingSessions);
  useEffect(sessions.start, [sessions]);
  return <RestingContext.Provider value={sessions}>{children}</RestingContext.Provider>;
}

/** Where sessions that are left rest; none where they are closed at once. */
export const useRestingSessions = () => useContext(RestingContext);
