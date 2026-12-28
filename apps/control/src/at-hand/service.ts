import type { AtHand, Caller } from "@aperture-browser/control-api";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { Forbidden, SessionNotFound } from "../errors.ts";

/** What an account keeps at hand: sessions and single tabs, of all it reaches, for itself alone. */
export interface AtHandsShape {
  readonly list: (caller: Caller) => Effect.Effect<ReadonlyArray<AtHand>, Forbidden>;
  /**
   * Keeps something at hand before `before`, or at the end; or lets go of it. Kept already
   * and with no place asked, it stays where it is. Answers with all that is kept then.
   */
  readonly keep: (
    caller: Caller,
    one: AtHand,
    kept: boolean,
    before: AtHand | null | undefined,
  ) => Effect.Effect<ReadonlyArray<AtHand>, Forbidden | SessionNotFound>;
}

export class AtHands extends Context.Service<AtHands, AtHandsShape>()(
  "@aperture-browser/control/AtHands",
) {}
