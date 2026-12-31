import type { Point, StrokePhase } from "@aperture-browser/session-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession, useSessionSnapshot } from "../session.tsx";
import {
  endedByLeaving,
  type Stroke,
  STROKE_FADES_MS,
  strokeOpacity,
  withPoint,
} from "../strokes.ts";

/** The others are told where a stroke goes this often at most. */
const DRAW_EVERY_MS = 24;
/** And where the pointer that draws is. */
const POINT_EVERY_MS = 40;

/** This member's, in the page's points. */
export interface Pencil {
  readonly begin: (at: Point) => void;
  readonly move: (at: Point) => void;
  /** Where it was last, if it is not told. */
  readonly end: (at?: Point) => void;
  /** Its pointer is over the page no more. */
  readonly leave: () => void;
}

export interface StrokesControl {
  readonly strokes: readonly Stroke[];
  readonly pencil: Pencil;
}

/** What the members draw over the watched tab: used anew for each tab. */
export function useStrokes(): StrokesControl {
  const session = useSession();
  const { presence } = useSessionSnapshot();
  const [strokes, setStrokes] = useState<readonly Stroke[]>([]);

  const add = useCallback(
    (member: number, stroke: number, phase: StrokePhase, { x, y }: Point) =>
      setStrokes((before) => withPoint(before, { member, stroke, phase, x, y }, performance.now())),
    [],
  );
  useEffect(
    () => session.onStroke((point) => add(point.member, point.stroke, point.phase, point)),
    [session, add],
  );
  useEffect(
    () =>
      setStrokes((before) => endedByLeaving(before, presence?.members ?? [], performance.now())),
    [presence],
  );

  useEffect(() => {
    const now = performance.now();
    const left = strokes
      .filter(({ endedAt }) => endedAt !== undefined)
      .map((stroke) => strokeOpacity(stroke, now) * STROKE_FADES_MS);
    if (left.length === 0) {
      return undefined;
    }
    const timer = setTimeout(
      () =>
        setStrokes((before) =>
          before.filter((stroke) => strokeOpacity(stroke, performance.now()) > 0),
        ),
      Math.min(...left) + 1,
    );
    return () => clearTimeout(timer);
  }, [strokes]);

  const own = useRef<{ readonly stroke: number; told: number; at: Point }>(undefined);
  const drawn = useRef(0);
  const pointed = useRef(0);
  const pencil = useMemo<Pencil>(() => {
    const draw = (phase: StrokePhase, at: Point) => {
      const you = session.getSnapshot().presence?.you;
      if (own.current === undefined || you === undefined) {
        return;
      }
      session.draw(own.current.stroke, phase, at);
      add(you, own.current.stroke, phase, at);
    };
    return {
      begin: (at) => {
        drawn.current += 1;
        own.current = { stroke: drawn.current, told: performance.now(), at };
        draw("start", at);
      },
      move: (at) => {
        const now = performance.now();
        if (now - pointed.current >= POINT_EVERY_MS) {
          pointed.current = now;
          session.point(at);
        }
        if (own.current === undefined) {
          return;
        }
        own.current.at = at;
        if (now - own.current.told >= DRAW_EVERY_MS) {
          own.current.told = now;
          draw("move", at);
        }
      },
      end: (at = own.current?.at) => {
        if (at !== undefined) {
          draw("end", at);
        }
        own.current = undefined;
      },
      leave: () => session.point(),
    };
  }, [session, add]);

  return { strokes, pencil };
}
