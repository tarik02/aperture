import * as Singleton from "effect/cluster/Singleton";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { Events } from "./service.ts";

/** How often events that were kept long enough are looked for. */
const LOOK_EVERY = Duration.hours(1);

const forgetting = Effect.gen(function* () {
  const events = yield* Events;

  yield* events.forget().pipe(
    Effect.catchCause((cause) => Effect.logError("old events were not forgotten", cause)),
    Effect.repeat(Schedule.spaced(LOOK_EVERY)),
  );
});

/**
 * Forgets, by one control plane at a time, the events that are older than they are kept
 * for: what is written of everything that is done would only grow.
 */
export const layer = Singleton.make("events/forgetting", forgetting);
