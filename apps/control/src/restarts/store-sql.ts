import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { all, done, first } from "../store/rows.ts";
import { Restart } from "./schemas.ts";
import { RestartsStore } from "./store.ts";

const Id = Schema.Struct({ sessionId: Schema.String });

/** The tries to start sessions again, in the SQL database. */
export const makeRestartsStore = Effect.fn("RestartsStore.make")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const find = Effect.fn("RestartsStore.find")(function* (sessionId: string) {
    return yield* sql`SELECT * FROM session_restarts WHERE session_id = ${sessionId}`.pipe(
      first(Restart),
    );
  });

  const on = Effect.fn("RestartsStore.on")(function* (nodeId: string) {
    return yield* sql`
      SELECT restarts.* FROM session_restarts AS restarts
      JOIN live_sessions AS sessions ON sessions.id = restarts.session_id
      WHERE sessions.node_id = ${nodeId}
    `.pipe(all(Restart));
  });

  const plan = Effect.fn("RestartsStore.plan")(function* (sessionId: string, nextAt: Date) {
    yield* sql`
      INSERT INTO session_restarts (session_id, next_at)
      SELECT id, ${nextAt} FROM live_sessions
      WHERE id = ${sessionId} AND desired_state = 'running'
      ON CONFLICT (session_id) DO NOTHING
    `.pipe(done);
  });

  const count = Effect.fn("RestartsStore.count")(function* (read: Restart, nextAt: Date) {
    const counted = yield* sql`
      UPDATE session_restarts SET tries = tries + 1, next_at = ${nextAt}, refused = NULL
      WHERE session_id = ${read.sessionId} AND tries = ${read.tries} AND given_up IS NULL
        AND EXISTS (
          SELECT 1 FROM live_sessions
          WHERE id = session_restarts.session_id AND desired_state = 'running'
        )
      RETURNING session_id
    `.pipe(first(Id));
    return Option.isSome(counted);
  });

  const tried = Effect.fn("RestartsStore.tried")(function* (
    sessionId: string,
    tries: number,
    came: { readonly refused: string | null; readonly nextAt: Date },
  ) {
    yield* sql`
      UPDATE session_restarts SET refused = ${came.refused}, next_at = ${came.nextAt}
      WHERE session_id = ${sessionId} AND tries = ${tries}
    `.pipe(done);
  });

  const giveUp = Effect.fn("RestartsStore.giveUp")(function* (read: Restart, reason: string) {
    const gaveUp = yield* sql`
      UPDATE session_restarts SET given_up = ${reason}
      WHERE session_id = ${read.sessionId} AND tries = ${read.tries} AND given_up IS NULL
      RETURNING session_id
    `.pipe(first(Id));
    return Option.isSome(gaveUp);
  });

  const forget = Effect.fn("RestartsStore.forget")(function* (sessionId: string) {
    yield* sql`DELETE FROM session_restarts WHERE session_id = ${sessionId}`.pipe(done);
  });

  return RestartsStore.of({ find, on, plan, count, tried, giveUp, forget });
});

export const layer = Layer.effect(RestartsStore, makeRestartsStore());
