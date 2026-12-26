import * as McpSchema from "effect/ai/McpSchema";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Queue from "effect/Queue";
import { Accounts } from "../accounts/service.ts";
import { watching } from "../mcp/caller.ts";
import { BROWSER_EVENT } from "../mcp/schemas.ts";
import { SessionTools } from "../mcp/service.ts";
import * as Secrets from "../secrets.ts";
import { Settings } from "../settings/service.ts";
import { after, now } from "../time.ts";
import { Vault } from "../vault/service.ts";
import type { Endpoint } from "./endpoint.ts";
import type { Subscription } from "./schemas.ts";
import { SubscriptionsStore } from "./store.ts";

/** How long a subscription is this program's: longer than one event takes to be sent. */
const LEASED_FOR = Duration.seconds(60);
/** How long a session's node gets to answer, so that one that hangs holds up no others. */
const ANSWERED_WITHIN = Duration.seconds(10);
/** How often it is looked for what is to be tried again, or was left by another program. */
const LOOK_EVERY = Duration.seconds(5);
const MOST_AT_ONCE = 32;

const REASONS: Readonly<Record<number, string>> = {
  [McpSchema.FORBIDDEN_ERROR_CODE]: "Access revoked",
  [McpSchema.NOT_FOUND_ERROR_CODE]: "Event source not found",
};

/**
 * Sends each subscription what came after its cursor, one event at a time, and moves the
 * cursor once the endpoint took it. An event is kept by the session alone until then: the
 * next program goes on from the cursor, and may send the last one again.
 */
export const makeDelivery = Effect.fn("Delivery.make")(function* (endpoint: Endpoint) {
  const store = yield* SubscriptionsStore;
  const accounts = yield* Accounts;
  const { events } = yield* SessionTools;
  const vault = yield* Vault;
  const { mcpWebhooks } = yield* Settings;
  const delivering = yield* FiberSet.make<void>();
  const woken = yield* Queue.sliding<void>(1);
  const wake = Effect.asVoid(Queue.offer(woken, undefined));

  const send = Effect.fn("Delivery.send")(function* (
    subscription: Subscription,
    about: string,
    body: object,
  ) {
    const { id, previousSecret, previousUntil } = subscription;
    const rotating = previousUntil !== null && previousUntil > (yield* now);
    const sealed = rotating && previousSecret !== null ? [previousSecret] : [];
    yield* endpoint.send({
      subscriptionId: id,
      url: subscription.url,
      secrets: yield* Effect.forEach([subscription.secret, ...sealed], (one) =>
        vault.open(one, id),
      ),
      id: `msg_${yield* Secrets.hash(`${id}\0${about}`)}`,
      body,
    });
  });

  const follow = Effect.fn("Delivery.follow")(function* (
    subscription: Subscription,
    lease: string,
  ) {
    const { id, sessionId, filter, since } = subscription;
    const credential = { kind: subscription.credentialKind, id: subscription.credentialId };
    let { cursor } = subscription;
    while (true) {
      // Who it is for may have lost the session since the event before.
      const caller = yield* watching(accounts.revalidate(credential));
      const page = yield* events
        .poll(caller, { session_id: sessionId, ...filter }, { cursor, maxEvents: 1 })
        .pipe(
          Effect.timeoutOrElse({
            duration: ANSWERED_WITHIN,
            orElse: () =>
              Effect.fail(new McpSchema.InternalError({ message: "The node did not answer" })),
          }),
        );
      if (page.truncated === true) {
        yield* send(subscription, `gap ${page.cursor}`, { type: "gap", cursor: page.cursor });
      }
      const wanted = page.events.filter(
        ({ timestamp }) => since === null || new Date(timestamp) >= since,
      );
      for (const event of wanted) {
        yield* send(subscription, `event ${event.eventId}`, {
          ...event,
          name: BROWSER_EVENT,
          cursor: page.cursor,
        });
      }
      ({ cursor } = page);
      const delivered = page.truncated === true || wanted.length > 0;
      const held = yield* store.advance(id, lease, {
        cursor,
        deliveredAt: delivered ? yield* now : null,
        until: yield* after(LEASED_FOR),
      });
      if (!held || page.hasMore !== true) {
        return;
      }
    }
  });

  const deliver = Effect.fn("Delivery.deliver")(function* (
    subscription: Subscription,
    lease: string,
  ) {
    const { id, ended } = subscription;
    if (ended !== null) {
      yield* send(subscription, "terminated", {
        type: "terminated",
        error: { code: ended, message: REASONS[ended] ?? "The subscription ended" },
      });
      yield* store.drop(id, lease);
      return;
    }
    yield* follow(subscription, lease);
    yield* store.release(id, lease);
  });

  const attempt = (subscription: Subscription, lease: string) => {
    const { id } = subscription;
    const end = ({ code }: McpSchema.Forbidden | McpSchema.NotFound) =>
      Effect.flatMap(now, (at) => store.end(id, lease, code, at));
    const later = () => Effect.flatMap(now, (at) => store.retry(id, lease, null, at));
    return deliver(subscription, lease).pipe(
      Effect.catchTags({
        EndpointFailed: ({ problem, gone }) =>
          gone
            ? store.drop(id, lease)
            : Effect.flatMap(now, (at) => store.retry(id, lease, problem, at)),
        Forbidden: end,
        NotFound: end,
        // The session does not run. It has other events once it does, which is heard of.
        Unsupported: () => store.release(id, lease),
        InternalError: later,
        InvalidParams: later,
        ResourceExhausted: later,
        Unsealable: (error) =>
          Effect.logError("a webhook subscription is dropped", error).pipe(
            Effect.andThen(store.drop(id, lease)),
          ),
      }),
      Effect.onInterrupt(() => Effect.flatMap(now, (at) => store.handOver(id, lease, at))),
      // Its lease runs out, and it is taken again.
      Effect.catchCause((cause) => Effect.logError("events were not delivered", cause)),
      Effect.andThen(wake),
    );
  };

  const look = Effect.fn("Delivery.look")(function* () {
    const at = yield* now;
    yield* store.removeExpired(at);
    const most = MOST_AT_ONCE - (yield* FiberSet.size(delivering));
    if (most <= 0) {
      return;
    }
    const lease = yield* Secrets.id;
    const taken = yield* store.take({
      urls: mcpWebhooks.urls,
      lease,
      now: at,
      until: yield* after(LEASED_FOR),
      most,
    });
    yield* Effect.forEach(
      taken,
      (subscription) => FiberSet.run(delivering, attempt(subscription, lease)),
      { discard: true },
    );
  });

  if (mcpWebhooks.urls.size > 0) {
    yield* look().pipe(
      Effect.catchCause((cause) => Effect.logError("webhooks were not looked after", cause)),
      Effect.andThen(Effect.timeoutOption(Queue.take(woken), LOOK_EVERY)),
      Effect.forever,
      Effect.forkScoped,
    );
  }

  return { wake };
});
