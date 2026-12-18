import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { Reach } from "../store/reach.ts";

/**
 * What a search asks the database for: what is typed, what the caller reaches, and whether
 * its sessions, its snapshots and the accounts are searched as well as its workspaces.
 */
export interface SearchAsked {
  readonly q: string;
  /** At most this many of each kind. */
  readonly limit: number;
  readonly reach: Reach;
  readonly sessions: boolean;
  readonly snapshots: boolean;
  /** Whether people and service accounts are searched, all of them: an admin's to look after. */
  readonly accounts: boolean;
}

/** Something a search found, with how well. */
export interface Found {
  readonly kind: "session" | "snapshot" | "workspace" | "person" | "service";
  readonly id: string;
  /** What it was called; none for what was called nothing. */
  readonly name: string | null;
  readonly detail: string | null;
  readonly workspaceId: string | null;
  /** Whether what was typed is the start of its id, which comes before any name. */
  readonly byId: boolean;
  /** How near its name and the rest are to what was typed, of 0 to 1; 1 for one found by its id. */
  readonly score: number;
}

/** Where sessions, snapshots, workspaces and accounts are searched for by what they are called. */
export interface SearchStoreShape {
  readonly find: (asked: SearchAsked) => Effect.Effect<ReadonlyArray<Found>>;
}

export class SearchStore extends Context.Service<SearchStore, SearchStoreShape>()(
  "@aperture-browser/control/SearchStore",
) {}
