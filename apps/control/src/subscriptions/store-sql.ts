import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { Credential } from "../accounts/service.ts";
import { all, done, first, one } from "../store/rows.ts";
import { type EndpointProblem, Subscription } from "./schemas.ts";
import {
  type BegunMessage,
  type NewSubscription,
  type Progress,
  type Renewal,
  SubscriptionsStore,
  type Taking,
} from "./store.ts";

/** Waits of 30 seconds, then 1, 2 and 4 minutes: about 8 minutes in all. */
const MOST_ATTEMPTS = 5;

const Id = Schema.Struct({ id: Schema.String });
const Count = Schema.Struct({ count: Schema.Int });

/** Webhook subscriptions in the SQL database. */
export const makeSubscriptionsStore = Effect.fn("SubscriptionsStore.make")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const find = Effect.fn("SubscriptionsStore.find")(function* (id: string, now: Date) {
    return yield* sql`
      SELECT * FROM event_subscriptions
      WHERE id = ${id} AND ended IS NULL AND expires_at > ${now}
    `.pipe(first(Subscription));
  });

  const count = Effect.fn("SubscriptionsStore.count")(function* (
    credential: Credential,
    now: Date,
  ) {
    const { count } = yield* sql`
      SELECT count(*)::int AS count FROM event_subscriptions
      WHERE credential_kind = ${credential.kind} AND credential_id = ${credential.id}
        AND expires_at > ${now}
    `.pipe(one(Count));
    return count;
  });

  const insert = Effect.fn("SubscriptionsStore.insert")(function* (
    added: NewSubscription,
    now: Date,
  ) {
    // One that ran out or ended is in the way of its successor until it is removed.
    const inserted = yield* sql`
      INSERT INTO event_subscriptions AS held (
        id, credential_kind, credential_id, session_id, filter, url, secret, since, cursor,
        expires_at, due_at
      )
      VALUES (
        ${added.id}, ${added.credentialKind}, ${added.credentialId}, ${added.sessionId},
        ${JSON.stringify(added.filter)}::jsonb, ${added.url}, ${added.secret}, ${added.since},
        ${added.cursor}, ${added.expiresAt}, ${now}
      )
      ON CONFLICT (id) DO UPDATE SET
        secret = EXCLUDED.secret, previous_secret = NULL, previous_until = NULL,
        since = EXCLUDED.since, cursor = EXCLUDED.cursor, expires_at = EXCLUDED.expires_at,
        ended = NULL, attempts = 0, suspended = false, message_about = NULL,
        message_id = NULL, due_at = EXCLUDED.due_at, lease = NULL,
        leased_until = NULL, last_delivery_at = NULL, last_error = NULL
      WHERE held.ended IS NOT NULL OR held.expires_at <= ${now}
      RETURNING id
    `.pipe(first(Id));
    return Option.isSome(inserted);
  });

  const renew = Effect.fn("SubscriptionsStore.renew")(function* (
    id: string,
    { expiresAt, secret }: Renewal,
    now: Date,
  ) {
    const rotated =
      secret === null
        ? sql``
        : sql`, previous_secret = secret, previous_until = ${secret.previousUntil},
            secret = ${secret.sealed}`;
    return yield* sql`
      UPDATE event_subscriptions
      SET expires_at = ${expiresAt}, attempts = 0, suspended = false, due_at = ${now} ${rotated}
      WHERE id = ${id} AND ended IS NULL AND expires_at > ${now}
      RETURNING *
    `.pipe(first(Subscription));
  });

  const remove = Effect.fn("SubscriptionsStore.remove")(function* (id: string) {
    const removed = yield* sql`
      DELETE FROM event_subscriptions WHERE id = ${id} RETURNING id
    `.pipe(first(Id));
    return Option.isSome(removed);
  });

  const removeExpired = Effect.fn("SubscriptionsStore.removeExpired")(function* (now: Date) {
    yield* sql`DELETE FROM event_subscriptions WHERE expires_at <= ${now}`.pipe(done);
  });

  const heard = Effect.fn("SubscriptionsStore.heard")(function* (
    sessionId: string,
    cursor: string,
    now: Date,
  ) {
    const due = yield* sql`
      UPDATE event_subscriptions SET due_at = ${now}
      WHERE session_id = ${sessionId} AND cursor IS DISTINCT FROM ${cursor} AND due_at IS NULL
        AND NOT suspended
      RETURNING id
    `.pipe(all(Id));
    return due.length > 0;
  });

  const take = Effect.fn("SubscriptionsStore.take")(function* ({
    urls,
    lease,
    now,
    until,
    most,
  }: Taking) {
    // What is heard from here on makes it due again: the work may be past it already.
    return yield* sql`
      UPDATE event_subscriptions SET lease = ${lease}, leased_until = ${until}, due_at = NULL
      WHERE id IN (
        SELECT id FROM event_subscriptions
        WHERE expires_at > ${now} AND ${sql.in("url", [...urls])}
          AND (leased_until <= ${now} OR (leased_until IS NULL AND due_at <= ${now}))
        ORDER BY due_at
        LIMIT ${most}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *
    `.pipe(all(Subscription));
  });

  const begin = Effect.fn("SubscriptionsStore.begin")(function* (
    id: string,
    lease: string,
    message: BegunMessage,
  ) {
    const held = yield* sql`
      UPDATE event_subscriptions
      SET message_about = ${message.about}, message_id = ${message.id}
      WHERE id = ${id} AND lease = ${lease}
      RETURNING id
    `.pipe(first(Id));
    return Option.isSome(held);
  });

  const advance = Effect.fn("SubscriptionsStore.advance")(function* (
    id: string,
    lease: string,
    to: Progress,
  ) {
    const held = yield* sql`
      UPDATE event_subscriptions
      SET cursor = ${to.cursor}, leased_until = ${to.until}, attempts = 0,
        last_error = ${to.problem}, last_delivery_at = COALESCE(${to.deliveredAt}, last_delivery_at)
      WHERE id = ${id} AND lease = ${lease}
      RETURNING id
    `.pipe(first(Id));
    return Option.isSome(held);
  });

  const release = Effect.fn("SubscriptionsStore.release")(function* (id: string, lease: string) {
    yield* sql`
      UPDATE event_subscriptions SET lease = NULL, leased_until = NULL
      WHERE id = ${id} AND lease = ${lease}
    `.pipe(done);
  });

  const handOver = Effect.fn("SubscriptionsStore.handOver")(function* (
    id: string,
    lease: string,
    dueAt: Date,
  ) {
    yield* sql`
      UPDATE event_subscriptions SET lease = NULL, leased_until = NULL, due_at = ${dueAt}
      WHERE id = ${id} AND lease = ${lease}
    `.pipe(done);
  });

  const retry = Effect.fn("SubscriptionsStore.retry")(function* (
    id: string,
    lease: string,
    problem: EndpointProblem,
    now: Date,
  ) {
    yield* sql`
      UPDATE event_subscriptions
      SET lease = NULL, leased_until = NULL, attempts = attempts + 1, last_error = ${problem},
        suspended = attempts + 1 >= ${MOST_ATTEMPTS},
        due_at = CASE WHEN attempts + 1 < ${MOST_ATTEMPTS}
          THEN ${now}::timestamptz + interval '30 seconds' * power(2, attempts) END
      WHERE id = ${id} AND lease = ${lease}
    `.pipe(done);
  });

  const drop = Effect.fn("SubscriptionsStore.drop")(function* (id: string, lease: string) {
    yield* sql`DELETE FROM event_subscriptions WHERE id = ${id} AND lease = ${lease}`.pipe(done);
  });

  const end = Effect.fn("SubscriptionsStore.end")(function* (
    id: string,
    lease: string,
    code: number,
    now: Date,
  ) {
    yield* sql`
      UPDATE event_subscriptions
      SET lease = NULL, leased_until = NULL, attempts = 0, ended = ${code}, due_at = ${now}
      WHERE id = ${id} AND lease = ${lease}
    `.pipe(done);
  });

  return SubscriptionsStore.of({
    find,
    count,
    insert,
    renew,
    remove,
    removeExpired,
    heard,
    take,
    begin,
    advance,
    release,
    handOver,
    retry,
    drop,
    end,
  });
});

export const layer = Layer.effect(SubscriptionsStore, makeSubscriptionsStore());
