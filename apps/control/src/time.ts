import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

/** This moment, as the database takes it. */
export const now = Clock.currentTimeMillis.pipe(Effect.map((millis) => new Date(millis)));

/** The moment that long before this one. */
export const ago = (duration: Duration.Duration) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis - Duration.toMillis(duration))),
  );

/** The moment that long after this one. */
export const after = (duration: Duration.Duration) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis + Duration.toMillis(duration))),
  );

/** When a credential ends that is to end at one moment and no later than another; never, where neither is. */
export const ends = (at: Date | null, latest: DateTime.Utc | null) => {
  const last = latest === null ? null : DateTime.toDate(latest);
  return at === null || (last !== null && last < at) ? last : at;
};
