import type { Caller, Engine } from "@aperture-browser/control-api";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
  type Forbidden,
  type NodeRefused,
  type NodeUnreachable,
  type SessionHasNoNode,
  type SessionNotFound,
  SnapshotEngineMismatch,
  type SnapshotNotFound,
} from "../errors.ts";
import type { Snapshot } from "./schemas.ts";
import type { SnapshotDescription } from "./store.ts";

export const profileEngine = (snapshot: Snapshot | undefined, engine: Engine | undefined) => {
  if (snapshot !== undefined && engine !== undefined && snapshot.engine !== engine) {
    return Effect.fail(
      new SnapshotEngineMismatch({
        engine,
        snapshotEngine: snapshot.engine,
        message: `a ${snapshot.engine} snapshot cannot be used with a ${engine} session`,
      }),
    );
  }
  return Effect.succeed(engine ?? snapshot?.engine ?? "chromium");
};

export interface TakeOptions {
  readonly name: string | undefined;
  readonly description: string | undefined;
  /** Left out, the tags of the snapshot it replaces, where it replaces one. */
  readonly tags: Readonly<Record<string, string>> | undefined;
  /**
   * A snapshot this one takes the place of: it is deleted once this is taken, and what
   * it was called, said to be and tagged with stays where nothing else is given.
   */
  readonly replaces: string | undefined;
}

/** Snapshots of sessions, wherever they were taken. */
export interface SnapshotsShape {
  /** Takes a snapshot of the caller's session, on the node the session is on. */
  readonly take: (
    caller: Caller,
    sessionId: string,
    options: TakeOptions,
  ) => Effect.Effect<
    Snapshot,
    | SessionNotFound
    | SessionHasNoNode
    | SnapshotNotFound
    | SnapshotEngineMismatch
    | NodeUnreachable
    | NodeRefused
    | Forbidden
  >;
  /** The caller's own snapshots; all of them for an admin. */
  readonly list: (caller: Caller) => Effect.Effect<ReadonlyArray<Snapshot>>;
  readonly get: (caller: Caller, id: string) => Effect.Effect<Snapshot, SnapshotNotFound>;
  /** Changes what a snapshot is called, said to be and tagged with; what is left out stays. */
  readonly describe: (
    caller: Caller,
    id: string,
    said: SnapshotDescription,
  ) => Effect.Effect<Snapshot, SnapshotNotFound | Forbidden>;
  /**
   * Deletes the snapshot where it is kept, and its record. Sessions created from it keep
   * working. One whose node is forgotten, and that no other node finds, is only forgotten.
   */
  readonly delete: (
    caller: Caller,
    id: string,
  ) => Effect.Effect<void, SnapshotNotFound | NodeUnreachable | NodeRefused | Forbidden>;
  /** Deletes all of an account's own snapshots, as the account is removed. */
  readonly deleteOwn: (accountId: string) => Effect.Effect<void, NodeUnreachable | NodeRefused>;
}

export class Snapshots extends Context.Service<Snapshots, SnapshotsShape>()(
  "@aperture-browser/control/Snapshots",
) {}
