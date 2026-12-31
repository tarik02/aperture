import {
  type Access,
  type Caller,
  covers,
  type Engine,
  type ObservedState,
  ProxyConfig,
  type SettingSource,
} from "@aperture-browser/control-api";
import { proto, type ProxyConfigInit } from "@aperture-browser/executor-client";
import * as UrlPath from "@aperture-browser/shared/url-path";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { accountOf, reaches } from "../accounts/caller.ts";
import {
  FileLinkInvalid,
  Forbidden,
  QuotaExceeded,
  NoNode,
  SessionHasNoNode,
  SessionNotFound,
  SnapshotNotFound,
  StorageStateUnsupported,
  WorkspaceNotFound,
} from "../errors.ts";
import { SYSTEM } from "../events/schemas.ts";
import { Events } from "../events/service.ts";
import * as Metrics from "../metrics.ts";
import { asked, checkEngine, checkProfile, engineMismatch } from "../nodes/asked.ts";
import type { Node } from "../nodes/schemas.ts";
import { Nodes } from "../nodes/service.ts";
import { browserOf, featuresOn } from "../policy/data.ts";
import { limitsOf } from "../policy/limits.ts";
import { type Effective, Policy } from "../policy/service.ts";
import type { Restart } from "../restarts/schemas.ts";
import { RestartsStore } from "../restarts/store.ts";
import type { Snapshot } from "../snapshots/schemas.ts";
import { profileEngine } from "../snapshots/service.ts";
import { SnapshotsStore } from "../snapshots/store.ts";
import { Tickets } from "../tickets/service.ts";
import { ownOf, reachOf } from "../store/reach.ts";
import { after, now } from "../time.ts";
import { Vault } from "../vault/service.ts";
import { sessionPath } from "../routing/paths.ts";
import type { Admission, FileLink, Observation, Session } from "./schemas.ts";
import { type ExpiryReasons, type NewSessionOptions, Sessions } from "./service.ts";
import { type ExpiryDue, type SessionDescription, SessionsStore } from "./store.ts";

const STATES: Record<proto.SessionState, ObservedState | undefined> = {
  [proto.SessionState.UNSPECIFIED]: undefined,
  [proto.SessionState.SUSPENDED]: "suspended",
  [proto.SessionState.STARTING]: "starting",
  [proto.SessionState.RESTORING]: "restoring",
  [proto.SessionState.RUNNING]: "running",
  [proto.SessionState.SUSPENDING]: "suspending",
  [proto.SessionState.FAILED]: "failed",
};

/** What a node says of a session; nothing where it says a state this program does not know. */
const observationOf = (session: proto.Session, engine: Engine): Observation | undefined => {
  const failure = engineMismatch(engine, session.engine);
  if (failure !== undefined) {
    return { id: session.id, state: "failed", failure, asleep: false };
  }
  const state = STATES[session.state];
  return state === undefined
    ? undefined
    : { id: session.id, state, failure: session.failure ?? null, asleep: session.asleep };
};

/** What a node says of a session as it is told: failed, for one that is started again no more. */
const toldOf = (seen: Observation, restart: Option.Option<Restart>): Observation =>
  seen.state === "suspended" && Option.isSome(restart) && restart.value.givenUp !== null
    ? { ...seen, state: "failed", failure: restart.value.givenUp }
    : seen;

/** Whether a session's record says already what its node says of it. */
const saysAlready = (record: Session, told: Observation) =>
  record.observedState === told.state &&
  record.failure === told.failure &&
  record.asleep === told.asleep &&
  record.unreachableSince === null &&
  (told.state !== "suspended" || record.suspendedSince !== null);

/** A session's routing as its node's executor takes it. */
const toExecutor = (proxy: ProxyConfig): ProxyConfigInit => ({
  upstreams: Object.fromEntries(
    Object.entries(proxy.upstreams ?? {}).map(([name, upstream]) => [name, { ...upstream }]),
  ),
  rules: proxy.rules.map((rule) => ({ ...rule })),
});

const UPLOADS = "uploads";
/** The directories of a session's files, each with the area of access its files are read by. */
const FILE_AREAS: Readonly<Record<string, keyof Access | undefined>> = {
  [UPLOADS]: "uploads",
  downloads: "downloads",
  recordings: "recordings",
  screenshots: "recordings",
};
const FILE_LINK_LASTS = Duration.minutes(5);
/**
 * How long a session that is to run may be at rest on its node before it is started again,
 * and between the first two tries: a session is at rest for a moment while it is suspended
 * and started again, as for a snapshot. Each try waits twice as long as the one before.
 */
const RESTART_AFTER = Duration.seconds(10);
/** How often it is tried before the session is told as failed. */
const RESTART_TRIES = 3;

const ProxyJson = Schema.fromJsonString(ProxyConfig);
const encodeProxy = Schema.encodeSync(ProxyJson);
const decodeProxy = Schema.decodeUnknownEffect(ProxyJson);

export const makeSessions = Effect.fn("Sessions.make")(function* () {
  const store = yield* SessionsStore;
  const restarts = yield* RestartsStore;
  const snapshots = yield* SnapshotsStore;
  const nodes = yield* Nodes;
  const tickets = yield* Tickets;
  const vault = yield* Vault;
  const events = yield* Events;
  const policy = yield* Policy;

  /** A session as an event is about it. */
  const about = (session: Session) =>
    ({
      resource: { kind: "session", id: session.id, label: session.label },
      ownerId: session.accountId,
      workspaceId: session.workspaceId,
    }) as const;

  const seal = (id: string, proxy: ProxyConfig | null) =>
    proxy === null ? Effect.succeed(null) : vault.seal(encodeProxy(proxy), id);

  /**
   * Writes what a node said of a session after its record was read. Not, where it was
   * observed anew meanwhile: that may be newer than what the node said. Whether the record
   * says it now.
   */
  const observe = Effect.fn(function* (
    record: Session,
    session: proto.Session,
    restart: Option.Option<Restart>,
  ) {
    const seen = observationOf(session, record.engine);
    if (seen === undefined) {
      return true;
    }
    const told = toldOf(seen, restart);
    return saysAlready(record, told) || (yield* store.observe(record, told, yield* now));
  });

  const gone = Effect.fn("Sessions.gone")(function* (node: Node, id: string) {
    yield* restarts.forget(id);
    yield* store.gone(node.id, id, yield* now);
  });

  /** The record of a session that is on the node. */
  const recordOn = (node: Node, id: string) =>
    Effect.map(
      store.find(id),
      Option.filter((record) => record.nodeId === node.id),
    );

  /**
   * Asks a node for a session and writes what it says. The node is followed by one control
   * plane while another asks it for something, and both write: whoever finds the session
   * observed anew by the other since it began asks again, so that what is written last is
   * what the node said last.
   */
  const refresh = Effect.fn(
    function* (node: Node, id: string) {
      const record = yield* recordOn(node, id);
      if (Option.isNone(record)) {
        return true;
      }
      const session = yield* nodes
        .executor(node)
        .sessions.get(id)
        .pipe(
          Effect.asSome,
          Effect.catchIf(
            (error) => error.code === "not_found",
            () => Effect.succeedNone,
          ),
        );
      if (Option.isNone(session)) {
        yield* gone(node, id);
        return true;
      }
      return yield* observe(record.value, session.value, yield* restarts.find(id));
    },
    Effect.repeat({ until: (written) => written }),
    Effect.asVoid,
  );

  const owned = Effect.fn(function* (caller: Caller, id: string) {
    const session = yield* store.find(id);
    const mine = Option.filter(session, (found) =>
      reaches(caller, found, { kind: "sessions", id: found.id }),
    );
    return yield* Option.match(mine, {
      onNone: () => Effect.fail(new SessionNotFound({ id })),
      onSome: Effect.succeed,
    });
  });

  const placed = Effect.fn("Sessions.placed")(function* (caller: Caller, id: string) {
    const session = yield* owned(caller, id);
    const node =
      session.nodeId === null
        ? Option.none<Node>()
        : yield* nodes.find(session.nodeId, session.engine);
    if (Option.isNone(node)) {
      return yield* new SessionHasNoNode({ id });
    }
    return { session, node: node.value };
  });

  const current = (id: string) =>
    store.find(id).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new SessionNotFound({ id })),
          onSome: Effect.succeed,
        }),
      ),
    );

  const readableSnapshot = Effect.fn(function* (caller: Caller, snapshotId: string) {
    const snapshot = Option.filter(yield* snapshots.find(snapshotId), (found) =>
      reaches(caller, found, { kind: "snapshots", id: found.id }),
    );
    if (Option.isNone(snapshot)) {
      return yield* new SnapshotNotFound({ id: snapshotId });
    }
    return snapshot.value;
  });

  const place = Effect.fn("Sessions.place")(function* (
    engine: Engine,
    snapshot: Snapshot | undefined,
    { suspended, proxy, storageState }: NewSessionOptions,
    effective: Effective,
  ) {
    const request = {
      engine,
      snapshotId: snapshot?.id,
      suspended,
      browser: browserOf(effective),
      ...(proxy === undefined ? {} : { proxy: toExecutor(proxy) }),
      ...(storageState === undefined ? {} : { storageState: JSON.stringify(storageState) }),
    };
    for (const node of yield* nodes.candidates()) {
      const offers = node.offers;
      if (!offers?.engines.includes(engine)) {
        continue;
      }
      if (
        snapshot !== undefined &&
        (snapshot.shared ? !offers.sharesSnapshots : node.id !== snapshot.nodeId)
      ) {
        continue;
      }
      const executor = nodes.executor(node);
      const session = yield* Effect.gen(function* () {
        // A node may have been downgraded since it advertised its engines.
        if (engine !== "chromium" && !(yield* executor.get).engines.includes(engine)) {
          return;
        }
        const features = featuresOn(offers.features, effective, engine);
        return yield* executor.sessions.create({
          ...request,
          limits: limitsOf(effective, node),
          ...(features === undefined ? {} : { features }),
        });
      }).pipe(
        asked(node),
        Effect.catchTag("NodeUnreachable", (error) =>
          Effect.logWarning(`node ${node.name} did not take a session: ${error.message}`),
        ),
      );
      if (session !== undefined) {
        return [node, session] as const;
      }
    }
    return yield* new NoNode({
      message: `no node is available to run this ${engine} session`,
    });
  });

  /** The level a quota is told as said by: none of a node's, nor hidden, is one. */
  const quotaLevel = (source: SettingSource) =>
    source === "node" || source === "owner" ? "default" : source;

  /** Whether a session is among those a quota of running sessions counts. */
  const countsAsRunning = (session: Session) =>
    session.desiredState === "running" &&
    session.observedState !== "gone" &&
    session.observedState !== "failed";

  /** Whether a quota is said of a person, and so counts their sessions alone. */
  const personal = (setting: Effective[keyof Effective]) =>
    setting.source === "account" || setting.source === "member";

  /**
   * Refuses one more session where its settings say there are as many as there may be. A
   * quota of a workspace's holds of all of it besides one said of a person in it, which
   * counts theirs alone.
   */
  const withinQuotas = Effect.fn("Sessions.withinQuotas")(function* (
    effective: Effective,
    workspaceId: string | null,
    accountId: string | null,
    asked: { readonly creating: boolean; readonly running: boolean },
  ) {
    const shared =
      workspaceId === null
        ? effective
        : yield* policy.of({ workspaceId, accountId: null, sessionId: null, pinned: false });
    const quotas: ReadonlyArray<{
      readonly setting: Effective[keyof Effective];
      readonly what: string;
      readonly counted: () => Effect.Effect<number>;
    }> = [
      ...(asked.creating && accountId !== null
        ? [
            {
              setting: effective.sessionsPerUser,
              what: "sessions of one user",
              counted: () => store.count({ workspaceId, accountId, running: false }),
            },
            ...(workspaceId === null
              ? []
              : [
                  {
                    setting: effective.sessionsPerWorkspace,
                    what: "sessions of the workspace",
                    counted: () => store.count({ workspaceId, accountId: null, running: false }),
                  },
                ]),
          ]
        : []),
      // A session of no workspace and nobody's is counted against nothing.
      ...(asked.running && (workspaceId !== null || accountId !== null)
        ? [
            {
              setting: shared.runningSessions,
              what: "running sessions",
              counted: () =>
                store.count({
                  workspaceId,
                  accountId: workspaceId === null ? accountId : null,
                  running: true,
                }),
            },
          ]
        : []),
      ...(asked.running &&
      workspaceId !== null &&
      accountId !== null &&
      personal(effective.runningSessions)
        ? [
            {
              setting: effective.runningSessions,
              what: "running sessions of one user",
              counted: () => store.count({ workspaceId, accountId, running: true }),
            },
          ]
        : []),
    ];
    for (const { setting, what, counted } of quotas) {
      if (typeof setting.value !== "number") {
        continue;
      }
      if ((yield* counted()) >= setting.value) {
        const level = quotaLevel(setting.source);
        return yield* new QuotaExceeded({
          what,
          level,
          limit: setting.value,
          message: `${setting.value} ${what} are the most there may be: the ${level} says so`,
        });
      }
    }
  });

  const create = Effect.fn("Sessions.create")(function* (
    caller: Caller,
    options: NewSessionOptions,
  ) {
    const account = yield* accountOf(caller);
    const workspaceId = options.workspaceId ?? null;
    // A token held to resources makes sessions only where it reaches what is made.
    if (
      caller.resources !== null &&
      (workspaceId === null || !caller.resources.workspaces.includes(workspaceId))
    ) {
      return yield* new Forbidden({
        message: "this token makes sessions only in the workspaces it is held to",
      });
    }
    if (workspaceId !== null && !caller.workspaces.some((one) => one.id === workspaceId)) {
      return yield* new WorkspaceNotFound({ id: workspaceId });
    }
    // A session of a snapshot has what the snapshot has: making one reads it.
    if (options.snapshotId !== undefined && !covers(caller.scopes, "snapshots:read")) {
      return yield* new Forbidden({ message: "this token is not for snapshots:read" });
    }
    const snapshot =
      options.snapshotId === undefined
        ? undefined
        : yield* readableSnapshot(caller, options.snapshotId);
    const engine = yield* profileEngine(snapshot, options.engine);
    if (engine !== "chromium" && options.storageState !== undefined) {
      return yield* new StorageStateUnsupported({
        engine,
        message: "starting with storage state requires Chromium",
      });
    }
    const effective = yield* policy.of({
      workspaceId,
      accountId: account.id,
      sessionId: null,
      pinned: false,
    });
    const asked = { creating: true, running: !options.suspended } as const;
    // Refused at once, before its node is asked; and again as its record is written, alone
    // among the others of its workspace, so that no two at once get past a quota.
    yield* withinQuotas(effective, workspaceId, account.id, asked);
    const placing = place(engine, snapshot, options, effective);
    const recorded = (node: Node, session: proto.Session) =>
      Effect.gen(function* () {
        yield* checkEngine(node, engine, session.engine);
        const created = session.createdAt;
        const at = yield* now;
        yield* store.alone(
          { workspaceId, accountId: account.id },
          Effect.andThen(
            withinQuotas(effective, workspaceId, account.id, asked),
            store.insert({
              id: session.id,
              engine,
              accountId: account.id,
              workspaceId,
              nodeId: node.id,
              desiredState: options.suspended ? "suspended" : "running",
              observedState: observationOf(session, engine)?.state ?? "starting",
              failure: session.failure ?? null,
              snapshotId: session.snapshotId ?? null,
              label: options.label ?? null,
              tags: options.tags,
              createdAt: created === undefined ? at : new Date(Number(created.seconds) * 1000),
              now: at,
            }),
          ),
        );
      });
    // A session its node made and that has no record is deleted again, however its record
    // was not written: refused, broken or interrupted.
    const [node, session] = yield* Effect.uninterruptibleMask((restore) =>
      Effect.tap(restore(placing), ([node, session]) =>
        restore(recorded(node, session)).pipe(
          Effect.onError(() => Effect.ignore(removedOn(node, session.id))),
        ),
      ),
    );
    yield* store.keepProxy(session.id, yield* seal(session.id, options.proxy ?? null));
    // What the node said of the session while there was no record of it was dropped.
    yield* Effect.ignore(refresh(node, session.id));
    const made = yield* Effect.orDie(current(session.id));
    yield* events.record({
      kind: "session.created",
      ...about(made),
      detail: {
        node: node.name,
        engine,
        snapshotId: made.snapshotId,
        suspended: options.suspended,
      },
    });
    return made;
  }, Metrics.sessionRequest("create"));

  const list = Effect.fn("Sessions.list")(function* (caller: Caller) {
    return yield* store.reachedBy(reachOf(caller));
  });

  const get = Effect.fn("Sessions.get")(function* (caller: Caller, id: string) {
    return yield* owned(caller, id);
  });

  const describe = Effect.fn("Sessions.describe")(function* (
    caller: Caller,
    id: string,
    said: SessionDescription,
  ) {
    yield* owned(caller, id);
    yield* store.describe(id, said);
    return yield* current(id);
  });

  const proxy = Effect.fn("Sessions.proxy")(function* (caller: Caller, id: string) {
    yield* owned(caller, id);
    const sealed = yield* store.proxyOf(id);
    if (Option.isNone(sealed)) {
      return null;
    }
    // One that does not open, as after the master key changed, is told as none: the
    // session's node still routes by it, and setting it again makes it known here.
    return yield* vault.open(sealed.value, id).pipe(
      Effect.flatMap(decodeProxy),
      Effect.catch(() => Effect.succeed(null)),
    );
  });

  const setProxy = Effect.fn("Sessions.setProxy")(function* (
    caller: Caller,
    id: string,
    given: ProxyConfig | null,
  ) {
    const { node } = yield* placed(caller, id);
    yield* nodes
      .executor(node)
      .sessions.setProxy(id, given === null ? undefined : toExecutor(given))
      .pipe(asked(node));
    yield* store.keepProxy(id, yield* seal(id, given));
  });

  const suspend = Effect.fn("Sessions.suspend")(function* (caller: Caller, id: string) {
    const { session, node } = yield* placed(caller, id);
    yield* restarts.forget(id);
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* store.desire(id, "suspended");
        yield* restore(nodes.executor(node).sessions.suspend(id).pipe(asked(node))).pipe(
          Effect.onError(() => Effect.ignore(store.desire(id, session.desiredState))),
        );
      }),
    );
    yield* Effect.ignore(refresh(node, id));
    yield* events.record({ kind: "session.suspended", ...about(session) });
    return yield* current(id);
  }, Metrics.sessionRequest("suspend"));

  const resume = Effect.fn("Sessions.resume")(function* (caller: Caller, id: string) {
    const { session, node } = yield* placed(caller, id);
    const executor = nodes.executor(node);
    yield* checkProfile(node, executor, session);
    yield* restarts.forget(id);
    const effective = yield* policy.of({
      workspaceId: session.workspaceId,
      accountId: session.accountId,
      sessionId: session.id,
      pinned: session.pinned,
    });
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* restore(
          store.alone(
            session,
            Effect.gen(function* () {
              const fresh = yield* current(id);
              // One that is to run is counted already, but where its node lost it or it failed.
              if (!countsAsRunning(fresh)) {
                yield* withinQuotas(effective, fresh.workspaceId, fresh.accountId, {
                  creating: false,
                  running: true,
                });
              }
              yield* store.desire(id, "running");
            }),
          ),
        );
        yield* restore(executor.sessions.resume(id).pipe(asked(node))).pipe(
          Effect.tap((resumed) => checkEngine(node, session.engine, resumed.engine)),
          Effect.onError(() => Effect.ignore(store.desire(id, session.desiredState))),
        );
      }),
    );
    yield* Effect.ignore(refresh(node, id));
    yield* events.record({ kind: "session.resumed", ...about(session) });
    return yield* current(id);
  }, Metrics.sessionRequest("resume"));

  /** Deletes a session on its node. */
  const removedOn = (node: Node, id: string) =>
    nodes
      .executor(node)
      .sessions.delete(id)
      .pipe(
        // A session its node has no more is deleted there already.
        Effect.catchIf(
          (error) => error.code === "not_found",
          () => Effect.void,
        ),
        asked(node),
      );

  /** Deletes a session on its node, and its record. */
  const drop = Effect.fn(function* (session: Session) {
    const node = session.nodeId === null ? Option.none<Node>() : yield* nodes.find(session.nodeId);
    // One that is on no node is had by nothing but its record.
    if (Option.isSome(node)) {
      yield* removedOn(node.value, session.id);
    }
    yield* store.delete(session.id, yield* now);
    yield* restarts.forget(session.id);
    yield* events.record({ kind: "session.deleted", ...about(session) });
  });

  const delete_ = Effect.fn("Sessions.delete")(function* (caller: Caller, id: string) {
    yield* drop(yield* owned(caller, id));
  }, Metrics.sessionRequest("delete"));

  const deleteOwn = Effect.fn("Sessions.deleteOwn")(function* (accountId: string) {
    yield* Effect.forEach(yield* store.reachedBy(ownOf(accountId)), drop, { discard: true });
  });

  const expire = Effect.fn("Sessions.expire")(function* (
    id: string,
    due: ExpiryDue,
    reasons: ExpiryReasons,
  ) {
    const at = yield* now;
    // Whether it is still due is decided as it is deleted, so that one pinned or resumed
    // since it was looked at stays; its node is asked after. What its node did not delete,
    // as it failed, broke or was interrupted, is tried again the next time.
    const expired = yield* Effect.uninterruptibleMask((restore) =>
      Effect.tap(store.expire(id, due, at), (found) =>
        Option.isNone(found)
          ? Effect.void
          : restore(
              Effect.gen(function* () {
                const { nodeId } = found.value;
                const node = nodeId === null ? Option.none<Node>() : yield* nodes.find(nodeId);
                // One that is on no node is had by nothing but its record.
                if (Option.isSome(node)) {
                  yield* removedOn(node.value, id);
                }
              }),
            ).pipe(Effect.onError(() => store.restore(id, at))),
      ),
    );
    if (Option.isNone(expired)) {
      return false;
    }
    const session = expired.value;
    yield* restarts.forget(id);
    const aged =
      due.createdBefore !== null &&
      DateTime.toEpochMillis(session.createdAt) <= due.createdBefore.getTime();
    yield* events.record({
      kind: "session.deleted",
      ...about(session),
      actor: SYSTEM,
      address: null,
      detail: { reason: aged ? reasons.aged : reasons.suspended },
    });
    return true;
  });

  const pin = Effect.fn("Sessions.pin")(function* (caller: Caller, id: string, pinned: boolean) {
    const session = yield* owned(caller, id);
    if (session.pinned === pinned) {
      return session;
    }
    const effective = yield* policy.of({
      workspaceId: session.workspaceId,
      accountId: session.accountId,
      sessionId: session.id,
      pinned: session.pinned,
    });
    const who = effective.pinning.value;
    const administers =
      session.workspaceId === null
        ? caller.admin ||
          Option.exists(caller.account, (account) => account.id === session.accountId)
        : caller.admin ||
          caller.workspaces.some((one) => one.id === session.workspaceId && one.role === "admin");
    // Whoever acts on a session unpins it, whoever its settings say pins it.
    if (pinned && (who === "nobody" || (who === "admins" && !administers))) {
      return yield* new Forbidden({
        message:
          who === "nobody"
            ? `nobody pins a session here: the ${effective.pinning.source} says so`
            : `only an admin of the workspace pins its sessions: the ${effective.pinning.source} says so`,
      });
    }
    const { workspaceId, accountId } = session;
    // A workspace's quota holds of all of it besides one said of a person, which counts theirs.
    const quotas =
      workspaceId === null
        ? [{ most: effective.maxPinnedSessions, of: accountId }]
        : [
            {
              most: (yield* policy.of({
                workspaceId,
                accountId: null,
                sessionId: null,
                pinned: false,
              })).maxPinnedSessions,
              of: null,
            },
            ...(accountId !== null && personal(effective.maxPinnedSessions)
              ? [{ most: effective.maxPinnedSessions, of: accountId }]
              : []),
          ];
    yield* store.alone(
      session,
      Effect.gen(function* () {
        for (const { most, of } of pinned ? quotas : []) {
          if (typeof most.value !== "number") {
            continue;
          }
          const already = yield* store.pinnedOf(workspaceId, of);
          if (already >= most.value) {
            return yield* new QuotaExceeded({
              what: "pinned sessions",
              level: quotaLevel(most.source),
              limit: most.value,
              message: `${most.value} pinned sessions are the most there are here: the ${most.source} says so`,
            });
          }
        }
        yield* store.pin(id, pinned);
      }),
    );
    yield* events.record({
      kind: pinned ? "session.pinned" : "session.unpinned",
      ...about(session),
    });
    yield* policy.touched();
    return yield* current(id);
  });

  const star = Effect.fn("Sessions.star")(function* (
    caller: Caller,
    id: string,
    starred: boolean,
    before: string | null | undefined,
  ) {
    const session = yield* owned(caller, id);
    // Starred again with no place asked, it stays where it is.
    if (starred === (session.starPosition !== null) && (!starred || before === undefined)) {
      return session;
    }
    yield* store.alone(
      session,
      Effect.gen(function* () {
        const others = (yield* store.starredOf(session.workspaceId, session.accountId)).filter(
          (one) => one !== id,
        );
        const at = before === undefined || before === null ? -1 : others.indexOf(before);
        yield* store.star(
          id,
          !starred ? others : at === -1 ? [...others, id] : others.toSpliced(at, 0, id),
        );
      }),
    );
    return yield* current(id);
  });

  /** Where a session is reached from outside: on its node, or through the proxy before it. */
  const reachedAt = (node: Node, id: string, origin: string) =>
    node.publicUrl === null
      ? `${origin}${sessionPath(node.id, id)}`
      : UrlPath.make`${UrlPath.raw(node.publicUrl)}/sessions/${id}`;

  const admit = Effect.fn("Sessions.admit")(function* (
    caller: Caller,
    id: string,
    options: { readonly name: string | undefined; readonly access: Access },
    origin: string,
  ) {
    const account = yield* accountOf(caller);
    const { node } = yield* placed(caller, id);
    const issued = yield* tickets.issue({
      sessionId: id,
      subject: account.id,
      name: options.name ?? account.name,
      access: options.access,
      until: caller.expiresAt,
    });
    return {
      ...issued,
      url: UrlPath.make`${UrlPath.raw(reachedAt(node, id, origin))}/?token=${issued.ticket}`,
    } satisfies Admission;
  });

  const fileLink = Effect.fn("Sessions.fileLink")(function* (
    caller: Caller,
    id: string,
    asked: {
      readonly path: string;
      readonly write: boolean;
      readonly lasts: Duration.Duration | undefined;
    },
    origin: string,
  ) {
    const account = yield* accountOf(caller);
    const { session, node } = yield* placed(caller, id);
    const [directory = "", ...below] = asked.path.split("/");
    const area = FILE_AREAS[directory];
    if (area === undefined || below.length === 0) {
      return yield* new FileLinkInvalid({ message: `${asked.path} is no file of a session` });
    }
    // What is put into a session is an upload, under a name and in no directory of its own.
    if (asked.write && (directory !== UPLOADS || below.length !== 1)) {
      return yield* new FileLinkInvalid({
        message: `a file is put at ${UPLOADS}/<name>, and nowhere else`,
      });
    }
    const effective = yield* policy.of({
      workspaceId: session.workspaceId,
      accountId: session.accountId,
      sessionId: session.id,
      pinned: session.pinned,
    });
    const turnedOff =
      area === "uploads"
        ? effective.uploads
        : area === "downloads"
          ? effective.downloads
          : asked.write
            ? effective.recording
            : undefined;
    if (turnedOff !== undefined && turnedOff.value === false) {
      return yield* new Forbidden({
        message: `the ${turnedOff.source} turns ${area} off for this session`,
      });
    }
    const named = below.map(encodeURIComponent).join("/");
    const route = asked.write ? `/${UPLOADS}/${named}` : `/files/${directory}/${named}`;
    const issued = yield* tickets.issue({
      sessionId: id,
      subject: account.id,
      name: account.name,
      access: { [area]: asked.write ? "w" : "r" },
      path: route,
      lasts: asked.lasts ?? FILE_LINK_LASTS,
      until: caller.expiresAt,
    });
    return {
      url: `${reachedAt(node, id, origin)}${route}?token=${issued.ticket}`,
      method: asked.write ? "PUT" : "GET",
      expiresAt: issued.expiresAt,
    } satisfies FileLink;
  });

  const heard = Effect.fn("Sessions.heard")(function* (node: Node, session: proto.Session) {
    const record = yield* recordOn(node, session.id);
    if (Option.isNone(record)) {
      return;
    }
    const seen = observationOf(session, record.value.engine);
    if (seen === undefined) {
      return;
    }
    // What is heard was so when the node looked, and another may have asked it since: it
    // says that there is something to ask for, and not what to write.
    if (!saysAlready(record.value, toldOf(seen, yield* restarts.find(session.id)))) {
      yield* Effect.ignore(refresh(node, session.id));
    }
  });

  /**
   * Starts the session again where it is to run and its node has it at rest, as after its
   * node lost what it ran: a while after it was first seen so, and again for as long as it
   * stays so, up to as often as it is tried. One that sat idle is not: whoever reaches it
   * resumes it. What came of it is kept in the database, so that the next to follow the
   * node goes on from there, and a try is counted before it is made, so that one is not
   * made again where whoever made it was ended by it.
   */
  const restart = Effect.fn("Sessions.restart")(function* (
    node: Node,
    record: Session,
    session: proto.Session,
    before: Option.Option<Restart>,
  ) {
    const { id } = session;
    if (
      session.state === proto.SessionState.STARTING ||
      session.state === proto.SessionState.SUSPENDING
    ) {
      return;
    }
    if (
      session.state !== proto.SessionState.SUSPENDED ||
      engineMismatch(record.engine, session.engine) !== undefined ||
      session.asleep ||
      record.desiredState !== "running"
    ) {
      if (Option.isSome(before)) {
        yield* restarts.forget(id);
      }
      return;
    }
    if (Option.isNone(before)) {
      yield* restarts.plan(id, yield* after(RESTART_AFTER));
      return;
    }
    const planned = before.value;
    if (
      planned.givenUp !== null ||
      (yield* now).getTime() < DateTime.toEpochMillis(planned.nextAt)
    ) {
      return;
    }
    if (planned.tries >= RESTART_TRIES) {
      const reason =
        planned.refused === null
          ? `it was started again ${planned.tries} times, and is at rest still`
          : `it was not started again: ${planned.refused}`;
      if (yield* restarts.giveUp(planned, reason)) {
        yield* Effect.logError(
          `session ${id} on node ${node.name} is to run and does not: ${reason}`,
        );
        yield* Effect.ignore(refresh(node, id));
      }
      return;
    }
    const tries = planned.tries + 1;
    const pause = Duration.times(RESTART_AFTER, 2 ** tries);
    if (!(yield* restarts.count(planned, yield* after(pause)))) {
      return;
    }
    yield* Effect.logWarning(
      `session ${id} is to run and node ${node.name} has it at rest; starting it again (${tries} of ${RESTART_TRIES})`,
    );
    const refused = yield* nodes
      .executor(node)
      .sessions.resume(id)
      .pipe(
        asked(node),
        Effect.tap((resumed) => checkEngine(node, record.engine, resumed.engine)),
        Effect.as(null),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
    yield* restarts.tried(id, tries, { refused, nextAt: yield* after(pause) });
    yield* Effect.ignore(refresh(node, id));
  });

  const reconcile = Effect.fn("Sessions.reconcile")(function* (node: Node) {
    // Read before the node is asked, as what is written of a session is held against it.
    const recorded = yield* store.on(node.id);
    const planned = new Map((yield* restarts.on(node.id)).map((one) => [one.sessionId, one]));
    const there = new Map(
      (yield* nodes.executor(node).sessions.list).map((session) => [session.id, session]),
    );
    const known = recorded.flatMap((record) => {
      const session = there.get(record.id);
      return session === undefined
        ? []
        : [{ record, session, before: Option.fromUndefinedOr(planned.get(record.id)) }];
    });
    yield* Effect.forEach(
      known,
      Effect.fnUntraced(function* ({ record, session, before }) {
        if (!(yield* observe(record, session, before))) {
          yield* refresh(node, record.id);
        }
      }),
      { discard: true },
    );
    yield* Effect.forEach(
      known,
      ({ record, session, before }) => restart(node, record, session, before),
      { concurrency: "unbounded", discard: true },
    );
    yield* Effect.forEach(
      recorded.filter((record) => !there.has(record.id)),
      (record) => refresh(node, record.id),
      { discard: true },
    );
  });

  const unreachable = Effect.fn("Sessions.unreachable")(function* (node: Node) {
    yield* store.unreachable(node.id, yield* now);
  });

  const unreachableExceptOn = Effect.fn("Sessions.unreachableExceptOn")(function* (
    alive: ReadonlyArray<Node>,
  ) {
    yield* store.unreachableExceptOn(
      alive.map((node) => node.id),
      yield* now,
    );
  });

  return Sessions.of({
    create,
    list,
    get,
    describe,
    proxy,
    setProxy,
    placed,
    suspend,
    resume,
    delete: delete_,
    deleteOwn,
    expire,
    pin,
    star,
    admit,
    fileLink,
    heard,
    gone,
    reconcile,
    unreachable,
    unreachableExceptOn,
  });
});

export const layer = Layer.effect(Sessions, makeSessions());
