import type { SettingValue } from "@aperture-browser/control-api";
import * as Sharding from "effect/cluster/Sharding";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { asked, engineMismatch } from "../nodes/asked.ts";
import type { Node } from "../nodes/schemas.ts";
import { Nodes } from "../nodes/service.ts";
import type { Session } from "../sessions/schemas.ts";
import { Sessions } from "../sessions/service.ts";
import { type ExpiryDue, SessionsStore } from "../sessions/store.ts";
import { ago, now } from "../time.ts";
import { behavesAsSaid, browserOf, featuresOn, offersAsSaid } from "./data.ts";
import { holds, limitsOf } from "./limits.ts";
import { type Effective, Policy } from "./service.ts";
import { PolicyStore } from "./store.ts";

/** How often sessions are looked at for what their settings say becomes of them. */
const LOOK_EVERY = Duration.minutes(1);
/** How often what was deleted long enough ago is removed for good. */
const PURGE_EVERY = Duration.hours(1);
/** How long changes are let gather before the sessions are looked at for them. */
const CHANGES_GATHER = Duration.seconds(1);

const placeOf = (session: Session) => ({
  workspaceId: session.workspaceId,
  accountId: session.accountId,
  sessionId: session.id,
  pinned: session.pinned,
});

/** Since when a session is to have gone by itself, as its settings say. */
const dueOf = (effective: Effective, at: number): ExpiryDue => {
  const before = (seconds: SettingValue) =>
    typeof seconds === "number" ? new Date(at - seconds * 1000) : null;
  return {
    createdBefore: before(effective.maxSessionAge.value),
    suspendedBefore: before(effective.deleteSuspendedAfter.value),
  };
};

/** Whether a session is to be deleted by itself, as it was read. */
const isDue = (session: Session, due: ExpiryDue) =>
  // A pinned session is never deleted but by someone.
  !session.pinned &&
  ((due.createdBefore !== null &&
    DateTime.toEpochMillis(session.createdAt) <= due.createdBefore.getTime()) ||
    (due.suspendedBefore !== null &&
      session.suspendedSince !== null &&
      DateTime.toEpochMillis(session.suspendedSince) <= due.suspendedBefore.getTime()));

/**
 * For as long as the scope lasts: deletes the sessions their settings say are to go, has
 * each node hold its sessions to the limits their settings say, and removes for good what
 * was deleted long enough ago. Each is done again a while after, by one control plane at a
 * time, and the limits at once when a setting changes, by the one it was changed through.
 */
export const makeLifecycle = Effect.fn("Lifecycle.make")(function* () {
  const policy = yield* Policy;
  const sessions = yield* Sessions;
  const records = yield* SessionsStore;
  const nodes = yield* Nodes;
  const store = yield* PolicyStore;
  const sharding = yield* Sharding.Sharding;

  const expire = Effect.fn("Lifecycle.expire")(function* () {
    const effectiveOf = yield* policy.snapshot();
    const at = (yield* now).getTime();
    const all = yield* records.list();
    yield* Effect.forEach(
      all,
      (session) => {
        const effective = effectiveOf(placeOf(session));
        const due = dueOf(effective, at);
        return !isDue(session, due)
          ? Effect.void
          : sessions
              .expire(session.id, due, {
                aged: `it was older than the ${effective.maxSessionAge.source} lets a session be`,
                suspended: `it stayed suspended longer than the ${effective.deleteSuspendedAfter.source} lets a session`,
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(`session ${session.id} was not deleted`, cause),
                ),
              );
      },
      { discard: true },
    );
  });

  const limit = Effect.fn("Lifecycle.limit")(function* () {
    const effectiveOf = yield* policy.snapshot();
    const recorded = new Map((yield* records.list()).map((session) => [session.id, session]));
    const onNode = Effect.fn(function* (node: Node) {
      const executor = nodes.executor(node);
      const there = yield* executor.sessions.list.pipe(asked(node));
      yield* Effect.forEach(
        there,
        (told) => {
          const session = recorded.get(told.id);
          if (
            session === undefined ||
            session.nodeId !== node.id ||
            engineMismatch(session.engine, told.engine) !== undefined
          ) {
            return Effect.void;
          }
          const effective = effectiveOf(placeOf(session));
          const wanted = limitsOf(effective, node);
          const features = featuresOn(node.offers?.features, effective, session.engine);
          const browser = browserOf(effective);
          return Effect.all(
            [
              holds(told.limits, wanted, node.offers?.limits)
                ? Effect.void
                : executor.sessions.setLimits(told.id, wanted).pipe(asked(node)),
              offersAsSaid(told.features, features, node.offers?.features)
                ? Effect.void
                : executor.sessions.setFeatures(told.id, features).pipe(asked(node)),
              behavesAsSaid(told.browser, browser)
                ? Effect.void
                : executor.sessions.setBrowser(told.id, browser).pipe(asked(node)),
            ],
            { discard: true },
          );
        },
        { discard: true },
      );
    });
    yield* Effect.forEach(
      yield* nodes.alive(),
      (node) =>
        onNode(node).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `the sessions of node ${node.name} were not held to their limits`,
              cause,
            ),
          ),
        ),
      { discard: true },
    );
  });

  const purge = Effect.fn("Lifecycle.purge")(function* () {
    const { purgeDeletedAfter } = (yield* policy.snapshot())({
      workspaceId: null,
      accountId: null,
      sessionId: null,
      pinned: false,
    });
    if (typeof purgeDeletedAfter.value === "number") {
      yield* store.purge(yield* ago(Duration.seconds(purgeDeletedAfter.value)));
    }
  });

  const looked = (what: string, effect: Effect.Effect<void>) =>
    effect.pipe(Effect.catchCause((cause) => Effect.logError(what, cause)));

  yield* sharding.registerSingleton(
    "lifecycle/sessions",
    Effect.andThen(
      looked("the sessions' settings were not looked after", expire()),
      looked("the sessions' limits were not looked after", limit()),
    ).pipe(Effect.repeat(Schedule.spaced(LOOK_EVERY))),
  );
  yield* sharding.registerSingleton(
    "lifecycle/purge",
    looked("what was deleted was not purged", purge()).pipe(
      Effect.repeat(Schedule.spaced(PURGE_EVERY)),
    ),
  );
  // Only the program a setting was changed through hears of it. That the other one has the
  // nodes held to their limits at the same time does no harm: both say the same to them.
  yield* policy.changes.pipe(
    Stream.debounce(CHANGES_GATHER),
    Stream.runForEach(() => looked("the sessions' limits were not looked after", limit())),
    Effect.forkScoped,
  );
});

export const layer = Layer.effectDiscard(makeLifecycle());
