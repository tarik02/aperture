import * as Schema from "effect/Schema";

/** A session that is started again, as it is to run and its node has it at rest. */
export const Restart = Schema.Struct({
  sessionId: Schema.String,
  /** How often it was tried. */
  tries: Schema.Number,
  /** When it is tried next. */
  nextAt: Schema.DateTimeUtcFromDate,
  /** Why its node did not start it the last time, where it said so. */
  refused: Schema.NullOr(Schema.String),
  /** Why it is tried no more; none while it is. */
  givenUp: Schema.NullOr(Schema.String),
});
export type Restart = typeof Restart.Type;
