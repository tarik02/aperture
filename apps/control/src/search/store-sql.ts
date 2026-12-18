import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";
import { reached } from "../store/reach.ts";
import { all } from "../store/rows.ts";
import { SearchStore, type SearchAsked } from "./store.ts";

const Found = Schema.Struct({
  kind: Schema.Literals(["session", "snapshot", "workspace", "person", "service"]),
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
  workspaceId: Schema.NullOr(Schema.String),
  byId: Schema.Boolean,
  score: Schema.Number,
});

/**
 * Where each kind is searched: its rows, what it shows, and what it is searched by. `text`
 * is said as the index of `0006_search` says it, which is used only for the same words.
 */
interface Source {
  readonly from: string;
  readonly columns: string;
  readonly name: string;
  readonly text: string;
}

const SESSIONS: Source = {
  from: "live_sessions",
  columns: "'session' AS kind, id, label AS name, observed_state AS detail, workspace_id::text",
  name: "label",
  text: "(coalesce(label, '') || ' ' || search_tags(tags))",
};

const SNAPSHOTS: Source = {
  from: "live_snapshots",
  columns: "'snapshot' AS kind, id, name, description AS detail, workspace_id::text",
  name: "name",
  text: "(coalesce(name, '') || ' ' || coalesce(description, '') || ' ' || search_tags(tags))",
};

const WORKSPACES: Source = {
  from: "live_workspaces",
  columns: "'workspace' AS kind, id::text, name, NULL::text AS detail, id::text AS workspace_id",
  name: "name",
  text: "name",
};

const ACCOUNTS: Source = {
  from: "live_accounts",
  columns: "kind, id::text, name, email AS detail, NULL::text AS workspace_id",
  name: "name",
  text: "(name || ' ' || coalesce(email, ''))",
};

/**
 * How near a word has to be to a word of what is searched, of 0 to 1: `pg_trgm`'s own 0.6
 * misses a letter left out of a short word, such as `chekout` for `checkout`.
 */
const NEAR = 0.45;

/** How long what is typed has to be to be taken as the start of an id. */
const ID_SHORTEST = 4;

/** What `LIKE` takes as itself, and not as any character or characters. */
const literally = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/** The search of the SQL database: by trigrams, which `pg_trgm` has. */
export const makeSearchStore = Effect.fn("SearchStore.make")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const find = Effect.fn("SearchStore.find")(function* (asked: SearchAsked) {
    const q = asked.q.trim().toLowerCase();
    const words = q.split(/\s+/).filter((word) => word.length > 0);
    if (words.length === 0) {
      return [];
    }

    /**
     * What is reached of a kind and found: what has `q` as the start of its id, and what
     * has each word in what it is searched by, or something near it. The nearer its name
     * is, the higher it is.
     */
    const of = (source: Source, reached: Fragment) => {
      const text = sql.literal(source.text);
      const columns = sql.literal(source.columns);
      const from = sql.literal(source.from);
      // Each word is in it, or near a word of it: the same for an index of trigrams.
      const matches = sql.and(
        words.map((word) => sql`(${text} ILIKE ${`%${literally(word)}%`} OR ${word} <% ${text})`),
      );
      // Of 0 to 1, its name weighed as three times the rest.
      const score = sql`(word_similarity(${q}, coalesce(${sql.literal(source.name)}, '')) * 3
        + word_similarity(${q}, ${text})) / 4`;
      const byName = sql`
        (SELECT ${columns}, FALSE AS by_id, (${score})::float8 AS score
          FROM ${from} WHERE ${reached} AND ${matches}
          ORDER BY score DESC LIMIT ${asked.limit})
      `;
      if (q.length < ID_SHORTEST || words.length > 1) {
        return sql`${byName}`.pipe(all(Found));
      }
      return sql`
        (SELECT ${columns}, TRUE AS by_id, 1::float8 AS score
          FROM ${from} WHERE ${reached} AND lower(id::text) LIKE ${`${literally(q)}%`}
          LIMIT ${asked.limit})
        UNION ALL ${byName}
      `.pipe(all(Found));
    };

    const { workspaces } = asked;
    const kinds = [
      asked.sessions === null ? [] : [of(SESSIONS, reached(sql, asked.sessions, "sessions"))],
      asked.snapshots === null ? [] : [of(SNAPSHOTS, reached(sql, asked.snapshots, "snapshots"))],
      workspaces === null
        ? []
        : [
            of(
              WORKSPACES,
              workspaces.ids === null
                ? sql.literal("TRUE")
                : workspaces.ids.length === 0
                  ? sql.literal("FALSE")
                  : sql`id IN ${sql.in(workspaces.ids)}`,
            ),
          ],
      asked.accounts ? [of(ACCOUNTS, sql.literal("TRUE"))] : [],
    ].flat();
    // `<%` is as near as the setting says, for this transaction alone.
    return yield* sql
      .withTransaction(
        sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${String(NEAR)}, true)`.pipe(
          Effect.andThen(Effect.all(kinds)),
        ),
      )
      .pipe(
        Effect.map((each) => each.flat()),
        Effect.orDie,
      );
  });

  return SearchStore.of({ find });
});

export const layer = Layer.effect(SearchStore, makeSearchStore());
