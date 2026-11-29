import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Failures from "./failures.ts";

const FIRST_POLL = Duration.millis(10);
const MAX_POLL_MS = 50;

/** A check that did not come true in time. */
export class TimedOut extends Schema.TaggedError<TimedOut>()("TimedOut", {
  what: Schema.String,
  within: Schema.String,
}) {
  override get message() {
    return `${this.what} did not happen within ${this.within}`;
  }
}

class NothingYet extends Schema.TaggedError<NothingYet>()("NothingYet", {}) {}

const looked = <A, E, R>(
  what: string,
  look: Effect.Effect<A | undefined | null | false, E, R>,
  within: Duration.Input,
): Effect.Effect<A, TimedOut, R> =>
  look.pipe(
    // A look that dies saw nothing either: what is asked may not be there to answer yet.
    Effect.catchCause(() => Effect.succeed(undefined)),
    Effect.flatMap((seen) =>
      seen !== undefined && seen !== null && seen !== false
        ? Effect.succeed(seen)
        : Effect.fail(new NothingYet()),
    ),
    Effect.retry(
      Schedule.exponential(FIRST_POLL).pipe(
        Schedule.modifyDelay(({ duration }) =>
          Effect.succeed(Duration.millis(Math.min(Duration.toMillis(duration), MAX_POLL_MS))),
        ),
        Schedule.upTo({ duration: within }),
      ),
    ),
    Effect.mapError(
      () => new TimedOut({ what, within: Duration.format(Duration.fromInputUnsafe(within)) }),
    ),
  );

/**
 * Looks until there is something to see: what `look` gives once it is neither undefined,
 * null nor false. A look that fails is a look that saw nothing yet. Where nothing came in
 * time, what there is to tell of the check is told there and then, see `Failures.look`.
 */
export const until = <A, E, R>(
  what: string,
  look: Effect.Effect<A | undefined | null | false, E, R>,
  within: Duration.Input = "15 seconds",
): Effect.Effect<A, TimedOut, R> =>
  looked(what, look, within).pipe(Effect.tapError(() => Failures.look));

/** Whether it comes true in time, for a check that says so itself. */
export const happens = <A, E, R>(
  look: Effect.Effect<A | undefined | null | false, E, R>,
  within: Duration.Input = "15 seconds",
): Effect.Effect<boolean, never, R> =>
  looked("it", look, within).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );
