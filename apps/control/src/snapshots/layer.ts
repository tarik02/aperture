import type { Caller } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { reaches } from "../accounts/caller.ts";
import { SnapshotNotFound } from "../errors.ts";
import { Events } from "../events/service.ts";
import { asked, checkEngine, checkProfile } from "../nodes/asked.ts";
import type { Node } from "../nodes/schemas.ts";
import { Nodes } from "../nodes/service.ts";
import { Sessions } from "../sessions/service.ts";
import { ownOf, reachOf } from "../store/reach.ts";
import { now } from "../time.ts";
import type { Snapshot } from "./schemas.ts";
import { profileEngine, Snapshots, type TakeOptions } from "./service.ts";
import { type SnapshotDescription, SnapshotsStore } from "./store.ts";

export const makeSnapshots = Effect.fn("Snapshots.make")(function* () {
  const store = yield* SnapshotsStore;
  const nodes = yield* Nodes;
  const sessions = yield* Sessions;
  const events = yield* Events;

  /** A snapshot as an event is about it. */
  const about = (snapshot: Snapshot) =>
    ({
      resource: { kind: "snapshot", id: snapshot.id, label: snapshot.name },
      ownerId: snapshot.accountId,
      workspaceId: snapshot.workspaceId,
    }) as const;

  const owned = Effect.fn(function* (caller: Caller, id: string) {
    const snapshot = yield* store.find(id);
    return yield* Option.match(
      Option.filter(snapshot, (found) =>
        reaches(caller, found, { kind: "snapshots", id: found.id }),
      ),
      {
        onNone: () => Effect.fail(new SnapshotNotFound({ id })),
        onSome: Effect.succeed,
      },
    );
  });

  /** A node that has the snapshot: the one it was taken on, or another that finds it. */
  const holder = Effect.fn(function* (snapshot: Snapshot) {
    const own = snapshot.nodeId === null ? Option.none<Node>() : yield* nodes.find(snapshot.nodeId);
    if (Option.isSome(own) || !snapshot.shared) {
      return own;
    }
    const alive = yield* nodes.alive();
    return Option.fromUndefinedOr(alive.find((node) => node.offers?.sharesSnapshots === true));
  });

  /** Deletes a snapshot where it is kept, and its record. */
  const remove = Effect.fn(function* (snapshot: Snapshot) {
    const node = yield* holder(snapshot);
    if (Option.isSome(node)) {
      yield* nodes
        .executor(node.value)
        .snapshots.delete(snapshot.id)
        .pipe(
          // A snapshot its node has no more is deleted there already.
          Effect.catchIf(
            (error) => error.code === "not_found",
            () => Effect.void,
          ),
          asked(node.value),
        );
    }
    yield* store.delete(snapshot.id, yield* now);
  });

  const take = Effect.fn("Snapshots.take")(function* (
    caller: Caller,
    sessionId: string,
    options: TakeOptions,
  ) {
    const { session, node } = yield* sessions.placed(caller, sessionId);
    const replaced =
      options.replaces === undefined ? undefined : yield* owned(caller, options.replaces);
    const engine = yield* profileEngine(replaced, session.engine);
    const name = options.name ?? replaced?.name ?? undefined;
    const executor = nodes.executor(node);
    yield* checkProfile(node, executor, session);
    const taken = yield* executor.snapshots.create({ sessionId, name }).pipe(asked(node));
    yield* checkEngine(node, engine, taken.engine).pipe(
      Effect.onError(() => Effect.ignore(executor.snapshots.delete(taken.id))),
    );
    const created = taken.createdAt;
    const kept = yield* store.insert({
      id: taken.id,
      engine,
      // Of no workspace, a snapshot is whose the session is, also when an admin takes it.
      // A workspace's names whoever took it, which is none for a token of no account.
      accountId:
        session.workspaceId === null
          ? session.accountId
          : Option.getOrNull(Option.map(caller.account, (account) => account.id)),
      workspaceId: session.workspaceId,
      name: taken.name ?? null,
      description: options.description ?? replaced?.description ?? null,
      tags: options.tags ?? replaced?.tags ?? {},
      sessionId,
      nodeId: node.id,
      shared: node.offers?.sharesSnapshots === true,
      createdAt: created === undefined ? yield* now : new Date(Number(created.seconds) * 1000),
    });
    // Only once the new one is there: a snapshot that could not be taken replaces nothing.
    yield* events.record({ kind: "snapshot.taken", ...about(kept), detail: { sessionId, engine } });
    if (replaced !== undefined) {
      yield* remove(replaced);
      yield* events.record({
        kind: "snapshot.replaced",
        ...about(replaced),
        detail: { by: kept.id },
      });
    }
    return kept;
  });

  const list = Effect.fn("Snapshots.list")(function* (caller: Caller) {
    return yield* store.reachedBy(reachOf(caller));
  });

  const get = Effect.fn("Snapshots.get")(function* (caller: Caller, id: string) {
    return yield* owned(caller, id);
  });

  const describe = Effect.fn("Snapshots.describe")(function* (
    caller: Caller,
    id: string,
    said: SnapshotDescription,
  ) {
    yield* owned(caller, id);
    yield* store.describe(id, said);
    return yield* owned(caller, id);
  });

  const drop = Effect.fn(function* (snapshot: Snapshot) {
    yield* remove(snapshot);
    yield* events.record({ kind: "snapshot.deleted", ...about(snapshot) });
  });

  const delete_ = Effect.fn("Snapshots.delete")(function* (caller: Caller, id: string) {
    yield* drop(yield* owned(caller, id));
  });

  const deleteOwn = Effect.fn("Snapshots.deleteOwn")(function* (accountId: string) {
    yield* Effect.forEach(yield* store.reachedBy(ownOf(accountId)), drop, { discard: true });
  });

  return Snapshots.of({ take, list, get, describe, delete: delete_, deleteOwn });
});

export const layer = Layer.effect(Snapshots, makeSnapshots());
