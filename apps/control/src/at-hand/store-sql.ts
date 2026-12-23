import type { AtHand } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { all, done } from "../store/rows.ts";
import { AtHandStore } from "./store.ts";

const Kept = Schema.Struct({
  sessionId: Schema.String,
  tab: Schema.NullOr(Schema.Int),
  accountId: Schema.NullOr(Schema.String),
  workspaceId: Schema.NullOr(Schema.String),
});

/** What accounts keep at hand, in the SQL database. */
export const makeAtHandStore = Effect.fn("AtHandStore.make")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const of = Effect.fn("AtHandStore.of")(function* (accountId: string) {
    return yield* sql`
      SELECT at_hand.session_id, at_hand.tab, sessions.account_id, sessions.workspace_id
      FROM at_hand JOIN live_sessions AS sessions ON sessions.id = at_hand.session_id
      WHERE at_hand.account_id = ${accountId}
      ORDER BY at_hand.position
    `.pipe(all(Kept));
  });

  const replace = Effect.fn("AtHandStore.replace")(function* (
    accountId: string,
    kept: ReadonlyArray<AtHand>,
  ) {
    yield* sql`DELETE FROM at_hand WHERE account_id = ${accountId}`.pipe(done);
    for (const [position, one] of kept.entries()) {
      yield* sql`
        INSERT INTO at_hand (account_id, position, session_id, tab)
        VALUES (${accountId}, ${position}, ${one.sessionId}, ${one.tab})
      `.pipe(done);
    }
  });

  return AtHandStore.of({ of, replace });
});

export const layer = Layer.effect(AtHandStore, makeAtHandStore());
