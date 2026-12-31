import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const engine = sql.literal(
    "engine text NOT NULL DEFAULT 'chromium' CHECK (engine IN ('chromium', 'firefox', 'webkit'))",
  );
  yield* sql`ALTER TABLE sessions ADD COLUMN ${engine}`;
  yield* sql`ALTER TABLE snapshots ADD COLUMN ${engine}`;
  yield* sql`CREATE OR REPLACE VIEW live_sessions AS SELECT * FROM sessions WHERE deleted_at IS NULL`;
  yield* sql`CREATE OR REPLACE VIEW live_snapshots AS SELECT * FROM snapshots WHERE deleted_at IS NULL`;
});
