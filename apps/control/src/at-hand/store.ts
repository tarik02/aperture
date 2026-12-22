import type { AtHand } from "@aperture-browser/control-api";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { Owned } from "../accounts/caller.ts";

/** Something kept at hand, with whose its session is. */
export type Kept = AtHand & Owned;

/** Where what accounts keep at hand is kept. */
export interface AtHandStoreShape {
  /** What an account keeps, in its order, but for what is of a deleted session. */
  readonly of: (accountId: string) => Effect.Effect<ReadonlyArray<Kept>>;
  /** Puts these in the place of all an account keeps. */
  readonly replace: (accountId: string, kept: ReadonlyArray<AtHand>) => Effect.Effect<void>;
}

export class AtHandStore extends Context.Service<AtHandStore, AtHandStoreShape>()(
  "@aperture-browser/control/AtHandStore",
) {}
