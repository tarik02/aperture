import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Where browser events are sent to: a row for each webhook subscription, kept until it runs
 * out or is given back. Any control plane on the database delivers for any of them, one at
 * a time: the one that has the lease.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE event_subscriptions (
      id text PRIMARY KEY,
      credential_kind text NOT NULL CHECK (credential_kind IN ('token', 'grant')),
      credential_id uuid NOT NULL,
      session_id text NOT NULL,
      filter jsonb NOT NULL,
      url text NOT NULL,
      secret text NOT NULL,
      previous_secret text,
      previous_until timestamptz,
      since timestamptz,
      cursor text,
      expires_at timestamptz NOT NULL,
      ended integer,
      attempts integer NOT NULL DEFAULT 0,
      suspended boolean NOT NULL DEFAULT false,
      message_about text,
      message_id text,
      due_at timestamptz,
      lease uuid,
      leased_until timestamptz,
      last_delivery_at timestamptz,
      last_error text
    )
  `;
  yield* sql`CREATE INDEX event_subscriptions_session_id ON event_subscriptions (session_id)`;
});
