import type { Caller, SearchHit } from "@aperture-browser/control-api";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** Sessions, snapshots, workspaces and accounts, by what they are called. */
export interface SearchShape {
  /**
   * What the caller may list and `q` finds, the best first: what has `q` as the start of its
   * id, then the nearest by name. What is searched is what the caller has as a member, an admin as much as anyone; an admin
   * finds the accounts as well.
   */
  readonly find: (
    caller: Caller,
    q: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<typeof SearchHit.Type>>;
}

export class Search extends Context.Service<Search, SearchShape>()(
  "@aperture-browser/control/Search",
) {}
