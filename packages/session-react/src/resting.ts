import type { Session } from "@aperture-browser/session-client";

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

/** The sessions left last, the oldest first, by what they were connected with. */
const resting = new Map<string, Resting>();

const end = ({ session, release }: Resting) => {
  release();
  session.close();
};

/** Keeps a session that is left connected, at rest, for `takeResting` to go on with. */
export function keepResting(key: string, session: Session) {
  const before = resting.get(key);
  if (before !== undefined) {
    end(before);
  }
  if (session.getSnapshot().connection.state !== "open") {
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
}

/** The session left with the same address, woken; none where it rests no more. */
export function takeResting(key: string, tab: number | undefined): Session | undefined {
  const found = resting.get(key);
  if (found === undefined) {
    return undefined;
  }
  found.release();
  found.session.wake(tab);
  return found.session;
}
