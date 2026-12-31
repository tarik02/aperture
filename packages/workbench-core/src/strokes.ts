import type { Member, Point, StrokePoint } from "@aperture-browser/session-client";

/** How long a stroke that ended takes to fade. */
export const STROKE_FADES_MS = 7000;
export const STROKE_WIDTH = 4;
/** A stroke that long is thinned out: nobody sees its every point. */
const STROKE_POINTS = 2048;

/** Times are of `performance.now`. */
export interface Stroke {
  readonly member: number;
  readonly stroke: number;
  readonly points: readonly Point[];
  readonly beganAt: number;
  /** None while it is drawn. */
  readonly endedAt: number | undefined;
}

export function withPoint(
  strokes: readonly Stroke[],
  { member, stroke, phase, x, y }: StrokePoint,
  now: number,
): readonly Stroke[] {
  const open = strokes.find(
    (one) => one.member === member && one.stroke === stroke && one.endedAt === undefined,
  );
  // A stroke whose start was missed begins where it is first seen.
  const points = [...(open?.points ?? []), { x, y }];
  const next: Stroke = {
    member,
    stroke,
    points: points.length > STROKE_POINTS ? points.filter((_, index) => index % 2 === 0) : points,
    beganAt: open?.beganAt ?? now,
    endedAt: phase === "end" ? now : undefined,
  };
  return open === undefined
    ? [...strokes, next]
    : strokes.map((one) => (one === open ? next : one));
}

/** Whoever left drew their last. */
export function endedByLeaving(
  strokes: readonly Stroke[],
  members: readonly Member[],
  now: number,
): readonly Stroke[] {
  const isLeft = ({ member, endedAt }: Stroke) =>
    endedAt === undefined && members.every(({ id }) => id !== member);
  return strokes.some(isLeft)
    ? strokes.map((stroke) => (isLeft(stroke) ? { ...stroke, endedAt: now } : stroke))
    : strokes;
}

export const strokeOpacity = ({ endedAt }: Stroke, now: number): number =>
  endedAt === undefined ? 1 : Math.max(0, 1 - (now - endedAt) / STROKE_FADES_MS);
