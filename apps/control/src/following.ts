import * as Sharding from "effect/cluster/Sharding";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Node } from "./nodes/schemas.ts";
import { Nodes } from "./nodes/service.ts";
import { Sessions } from "./sessions/service.ts";
import { keepaliveEvery, Settings } from "./settings/service.ts";
import { Subscriptions } from "./subscriptions/service.ts";

/** How long a node that did not answer is left alone before it is asked again. */
const AGAIN_AFTER = "1 second";
/** How often a node's sessions are compared with their records, beside what it tells. */
const RECONCILE_EVERY = "5 seconds";
/** How often the nodes are looked at at least, so that a new one is soon followed. */
const LOOK_EVERY = Duration.seconds(2);

// A node that comes back at another address, or with another token, is followed anew. It
// has the token in it, and is for this program alone: a job is told by its node's id.
const key = (node: Node) => [node.id, node.internalUrl, node.operatorToken].join("\n");

/**
 * Follows the nodes that are alive, for as long as the scope lasts: what each says of its
 * sessions is written into their records. The sessions of a node that falls silent or
 * does not answer are marked as out of reach, and stay as they were last seen. Of the
 * control planes on a database one follows a node, and each follows some.
 */
export const makeFollowing = Effect.fn("Following.make")(function* () {
  const nodes = yield* Nodes;
  const sessions = yield* Sessions;
  const settings = yield* Settings;
  const subscriptions = yield* Subscriptions;
  const sharding = yield* Sharding.Sharding;
  const offered = yield* FiberMap.make<string>();

  const hear = Effect.fn("Following.hear")(function* (node: Node) {
    const executor = nodes.executor(node);
    yield* nodes.describe(node, yield* executor.get);
    yield* sessions.reconcile(node);
    const watched = executor.sessions.watch.pipe(
      Stream.runForEach(({ event }) => {
        switch (event.case) {
          case "session":
            return sessions.heard(node, event.value);
          case "gone":
            return sessions.gone(node, event.value);
          case "eventsHead":
            return subscriptions.heard(event.value.sessionId, event.value.cursor);
          default:
            // A node of a later version tells more.
            return Effect.void;
        }
      }),
    );
    // A node tells what it sees when it looks, so a session that came and went
    // between two looks is never told of, nor told gone: the records are brought
    // to what the node has every so often as well.
    const reconciled = sessions.reconcile(node).pipe(Effect.delay(RECONCILE_EVERY), Effect.forever);
    yield* Effect.raceFirst(watched, reconciled);
  });

  const follow = Effect.fn("Following.follow")(function* (node: Node) {
    yield* hear(node).pipe(
      Effect.catchCause((cause) => Effect.logWarning(`node ${node.name} is not followed`, cause)),
      // A stream that ends says as much as one that fails: the node is not heard.
      Effect.andThen(sessions.unreachable(node)),
      // A job that dies is begun by nobody until it is another control plane's to do: this
      // one goes on, also where the database is gone together with the node.
      Effect.catchCause((cause) =>
        Effect.logWarning(`the sessions of node ${node.name} were not marked out of reach`, cause),
      ),
      Effect.repeat(Schedule.spaced(AGAIN_AFTER)),
    );
  });

  /** Has the node followed, here or by another control plane, for as long as this runs. */
  const offer = (node: Node) =>
    sharding
      .registerSingleton(`following/${node.id}`, follow(node))
      .pipe(Effect.andThen(Effect.never), Effect.scoped);

  /** Every control plane offers the same nodes, so that any of them can follow each. */
  const look = Effect.fn("Following.look")(function* () {
    const alive = yield* nodes.alive();
    const keys = new Set(alive.map(key));
    // Before the others: a node that is followed anew is offered as the same job.
    for (const [offeredKey] of offered) {
      if (!keys.has(offeredKey)) {
        yield* FiberMap.remove(offered, offeredKey);
      }
    }
    yield* Effect.forEach(
      alive,
      (node) => FiberMap.run(offered, key(node), offer(node), { onlyIfMissing: true }),
      { discard: true },
    );
  });

  const noteSilent = Effect.fn("Following.noteSilent")(function* () {
    yield* sessions.unreachableExceptOn(yield* nodes.alive());
    yield* nodes.noteSilent();
  });

  const every = Schedule.spaced(Duration.min(keepaliveEvery(settings), LOOK_EVERY));
  yield* look().pipe(
    Effect.catchCause((cause) => Effect.logError("the nodes could not be looked at", cause)),
    Effect.repeat(every),
    Effect.forkScoped,
  );
  yield* sharding.registerSingleton(
    "following/silent",
    noteSilent().pipe(
      Effect.catchCause((cause) =>
        Effect.logError("the nodes that fell silent were not noted", cause),
      ),
      Effect.repeat(every),
    ),
  );
});

export const layer = Layer.effectDiscard(makeFollowing());
