import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * A session is starred, which shows it above the others of its workspace, or of its
 * account's own, where it stands among the starred: by its place, lowest first. That is
 * how it is shown and nothing else, as pinned is how long it stays.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE sessions ADD COLUMN star_position integer`;
  // A view has the columns its table had when it was made.
  yield* sql`CREATE OR REPLACE VIEW live_sessions AS SELECT * FROM sessions WHERE deleted_at IS NULL`;
});
