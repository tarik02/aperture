import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { Restart } from "./schemas.ts";

/**
 * Where it is kept how often a session was started again. What is written of a try that was
 * read is written only while it stands as it was read, so that one try is one control
 * plane's, and none is counted of a session somebody suspended or resumed meanwhile.
 */
export interface RestartsStoreShape {
  readonly find: (sessionId: string) => Effect.Effect<Option.Option<Restart>>;
  /** Those of the sessions that are on a node. */
  readonly on: (nodeId: string) => Effect.Effect<ReadonlyArray<Restart>>;
  /** Notes that a session is to be started again at that time, if it is to run still. */
  readonly plan: (sessionId: string, nextAt: Date) => Effect.Effect<void>;
  /** Counts one more try before it is made. Whether it is the caller's to make. */
  readonly count: (read: Restart, nextAt: Date) => Effect.Effect<boolean>;
  /** Writes what came of a try that was counted, and when the next is. */
  readonly tried: (
    sessionId: string,
    tries: number,
    came: { readonly refused: string | null; readonly nextAt: Date },
  ) => Effect.Effect<void>;
  /** Notes why a session is started no more. Whether nobody else did. */
  readonly giveUp: (read: Restart, reason: string) => Effect.Effect<boolean>;
  /** Forgets a session's tries: it runs, or somebody asked for something else. */
  readonly forget: (sessionId: string) => Effect.Effect<void>;
}

export class RestartsStore extends Context.Service<RestartsStore, RestartsStoreShape>()(
  "@aperture-browser/control/RestartsStore",
) {}
