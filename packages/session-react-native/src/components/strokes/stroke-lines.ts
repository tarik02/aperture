import type { Point } from "@aperture-browser/session-client";

/** How far a line may be from the curve it stands for. */
const OFF_BY = 0.15;

export interface Line {
  /** Its middle. */
  readonly x: number;
  readonly y: number;
  readonly length: number;
  /** In radians. */
  readonly turn: number;
}

export interface Piece {
  readonly points: readonly Point[];
  readonly isFirst: boolean;
  readonly isLast: boolean;
}

const PIECE_POINTS = 32;

/** All but the last stay as they are while a stroke is drawn. */
export function piecesOf(points: readonly Point[]): readonly Piece[] {
  const pieces: Piece[] = [];
  for (let from = 0; from === 0 || from < points.length - 2; from += PIECE_POINTS) {
    const to = from + PIECE_POINTS + 2;
    pieces.push({
      points: points.slice(from, to),
      isFirst: from === 0,
      isLast: to >= points.length,
    });
  }
  return pieces;
}

const between = (one: Point, other: Point): Point => ({
  x: (one.x + other.x) / 2,
  y: (one.y + other.y) / 2,
});

/** Through the middle of each stretch, bent at the points: a hand's line has no corners. */
function bent({ points, isFirst, isLast }: Piece): readonly Point[] {
  const [first, second] = points;
  const last = points.at(-1);
  if (first === undefined || second === undefined || last === undefined) {
    return points;
  }
  const line: Point[] = [isFirst ? first : between(first, second)];
  for (const [index, by] of points.entries()) {
    const after = points[index + 1];
    const from = points[index - 1];
    if (from !== undefined && after !== undefined) {
      line.push(...curve(between(from, by), by, between(by, after)));
    }
  }
  if (isLast) {
    line.push(last);
  }
  return line;
}

function curve(from: Point, by: Point, to: Point): readonly Point[] {
  const bend = Math.hypot(from.x - 2 * by.x + to.x, from.y - 2 * by.y + to.y);
  const steps = Math.max(1, Math.ceil(Math.sqrt(bend / (4 * OFF_BY))));
  return Array.from({ length: steps }, (_, step) => {
    const at = (step + 1) / steps;
    const along = (a: number, b: number, c: number) =>
      (1 - at) ** 2 * a + 2 * (1 - at) * at * b + at ** 2 * c;
    return { x: along(from.x, by.x, to.x), y: along(from.y, by.y, to.y) };
  });
}

function awayFrom(point: Point, from: Point, to: Point): number {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return length === 0
    ? Math.hypot(point.x - from.x, point.y - from.y)
    : Math.abs((to.x - from.x) * (from.y - point.y) - (from.x - point.x) * (to.y - from.y)) /
        length;
}

/** As few points as say the same. */
function straightened(points: readonly Point[]): readonly Point[] {
  const kept: Point[] = [];
  let from: Point | undefined;
  let skipped: Point[] = [];
  for (const [index, point] of points.entries()) {
    const after = points[index + 1];
    skipped.push(point);
    if (
      from === undefined ||
      after === undefined ||
      skipped.some((one) => from !== undefined && awayFrom(one, from, after) > OFF_BY)
    ) {
      kept.push(point);
      from = point;
      skipped = [];
    }
  }
  return kept;
}

export function linesOf(piece: Piece, scale: number): readonly Line[] {
  const points = straightened(
    bent({ ...piece, points: piece.points.map(({ x, y }) => ({ x: x * scale, y: y * scale })) }),
  );
  const [first] = points;
  if (first !== undefined && points.length === 1) {
    return [{ ...first, length: 0, turn: 0 }];
  }
  return points.flatMap((to, index) => {
    const from = points[index - 1];
    return from === undefined
      ? []
      : [
          {
            ...between(from, to),
            length: Math.hypot(to.x - from.x, to.y - from.y),
            turn: Math.atan2(to.y - from.y, to.x - from.x),
          },
        ];
  });
}
