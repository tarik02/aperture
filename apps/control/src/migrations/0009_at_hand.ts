import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * What an account keeps at hand: sessions, and single tabs of them by the tab's number,
 * lowest position first. Only a way to find them again, so nothing of it is kept once it is
 * let go, or once its session or its account is removed for good.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE at_hand (
      account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
      position integer NOT NULL,
      session_id text NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      tab integer CHECK (tab >= 0),
      PRIMARY KEY (account_id, position)
    )
  `;
  yield* sql`CREATE INDEX at_hand_session_id ON at_hand (session_id)`;
});
