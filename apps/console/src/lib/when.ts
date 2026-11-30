/** A moment as the lists tell it: its day, and its time to the minute. */
export const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A moment as what tells all of one thing tells it: to the second. */
export const whenExact = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

// In English as the sentences it stands in are, whatever language the browser prefers.
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

const UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 60 * 60_000],
  ["month", 30 * 24 * 60 * 60_000],
  ["week", 7 * 24 * 60 * 60_000],
  ["day", 24 * 60 * 60_000],
  ["hour", 60 * 60_000],
  ["minute", 60_000],
];

/** A moment as how long ago it was, in the largest unit it is a whole one of. */
export const ago = (epochMilliseconds: number, now = Date.now()) => {
  const since = epochMilliseconds - now;
  const unit = UNITS.find(([, length]) => Math.abs(since) >= length);
  return unit === undefined
    ? relative.format(0, "second")
    : relative.format(Math.round(since / unit[1]), unit[0]);
};
