import type { Engine } from "@aperture-browser/control-api";
import * as Context from "effect/Context";
import type { Reach } from "../store/reach.ts";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { Snapshot } from "./schemas.ts";

export interface NewSnapshot {
  readonly id: string;
  readonly engine: Engine;
  /** Who made it: always said of what is of no workspace, which is that account's own. */
  readonly accountId: string | null;
  readonly workspaceId: string | null;
  readonly name: string | null;
  readonly description: string | null;
  readonly tags: Readonly<Record<string, string>>;
  readonly sessionId: string;
  readonly nodeId: string;
  readonly shared: boolean;
  readonly createdAt: Date;
}

export interface SnapshotDescription {
  readonly name?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly tags?: Readonly<Record<string, string>> | undefined;
}

/** Where the records of snapshots are kept: whose each is, and where it is found. */
export interface SnapshotsStoreShape {
  readonly insert: (snapshot: NewSnapshot) => Effect.Effect<Snapshot>;
  readonly find: (id: string) => Effect.Effect<Option.Option<Snapshot>>;
  readonly list: () => Effect.Effect<ReadonlyArray<Snapshot>>;
  /** The snapshots reached as `reach` says, the oldest first. */
  readonly reachedBy: (reach: Reach) => Effect.Effect<ReadonlyArray<Snapshot>>;
  /** Writes what a snapshot is called, said to be and tagged with; what is left out stays. */
  readonly describe: (id: string, said: SnapshotDescription) => Effect.Effect<void>;
  /** Deletes a snapshot's record: it is kept, and found by nothing again. */
  readonly delete: (id: string, at: Date) => Effect.Effect<void>;
}

export class SnapshotsStore extends Context.Service<SnapshotsStore, SnapshotsStoreShape>()(
  "@aperture-browser/control/SnapshotsStore",
) {}
