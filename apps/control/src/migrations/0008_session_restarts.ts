import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The sessions that are to run and that their nodes have at rest: how often each was
 * started again, when it is next, and why it is not any more once it was tried as often as
 * it is. A row is there only for as long as that lasts. It is a table of its own, so that
 * `live_sessions` stays as it is for a control plane of the version before, which reads it
 * meanwhile.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE session_restarts (
      session_id text PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
      tries integer NOT NULL DEFAULT 0,
      next_at timestamptz NOT NULL,
      -- Why its node did not start it the last time, where it said so.
      refused text,
      given_up text
    )
  `;
});
