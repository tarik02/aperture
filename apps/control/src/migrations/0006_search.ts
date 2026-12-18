import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Sessions, snapshots, workspaces and accounts are searched by what they are called, typos
 * and all, in the database: by trigrams, which `pg_trgm` has. It is a trusted extension, so
 * the database's owner makes it. What each is searched by is indexed as `search/store-sql.ts`
 * asks for it, which has to say it the same for the index to be used.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`;
  // A tag is searched for as it is asked for in a list: `name=value`.
  yield* sql`
    CREATE FUNCTION search_tags(tags jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN (SELECT coalesce(string_agg(key || '=' || value, ' '), '') FROM jsonb_each_text(tags))
  `;
  yield* sql`
    CREATE INDEX sessions_search ON sessions
    USING gin ((coalesce(label, '') || ' ' || search_tags(tags)) gin_trgm_ops)
    WHERE deleted_at IS NULL
  `;
  yield* sql`
    CREATE INDEX snapshots_search ON snapshots
    USING gin ((coalesce(name, '') || ' ' || coalesce(description, '') || ' ' || search_tags(tags)) gin_trgm_ops)
    WHERE deleted_at IS NULL
  `;
  yield* sql`
    CREATE INDEX workspaces_search ON workspaces USING gin (name gin_trgm_ops)
    WHERE deleted_at IS NULL
  `;
  yield* sql`
    CREATE INDEX accounts_search ON accounts
    USING gin ((name || ' ' || coalesce(email, '')) gin_trgm_ops)
    WHERE deleted_at IS NULL
  `;
});
