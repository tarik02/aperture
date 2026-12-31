import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import { PanResponder, useAnimatedValue } from "react-native";
import { TOUCHED } from "../../platform.ts";
import { wentBy } from "../../ui/finger.ts";
import { SETTLES, useMove } from "../../ui/motion.tsx";

export const SLIDES_MS = 250;
const DRAGS_AFTER = 5;
const EDGE = 24;
const SCROLLS_BY = 8;
const SCROLLS_EVERY_MS = 16;

export interface Strip {
  readonly room: number;
  readonly scrolled: RefObject<number>;
  readonly furthest: number;
  readonly scrollTo: (x: number) => void;
}

export interface TabDragOptions {
  readonly strip: Strip;
  readonly width: number;
  readonly left: number;
  readonly last: number;
  readonly isDragged: boolean;
  readonly canDrag: boolean;
  readonly slides: boolean;
  readonly onLift: () => void;
  readonly onCarry: (left: number) => void;
  readonly onDrop: (left: number) => void;
}

export function useTabDrag(options: TabDragOptions) {
  const { left, isDragged, slides } = options;
  const move = useMove();
  const x = useAnimatedValue(left);
  const now = useRef(options);
  now.current = options;

  const place = useEffectEvent(() => {
    if (isDragged) {
      return;
    }
    if (slides) {
      // Laid out, as a tab's preview has to know where it is.
      move(x, left, { duration: SLIDES_MS, easing: SETTLES, isLaidOut: true });
    } else {
      x.setValue(left);
    }
  });
  useLayoutEffect(() => place(), [left, isDragged]);

  const drag = useMemo(() => {
    let isHeld = false;
    let from = 0;
    let scrolledFrom = 0;
    let by = 0;
    let at = 0;
    let edging: ReturnType<typeof setInterval> | undefined;

    const follow = () => {
      const { strip, last, onCarry } = now.current;
      at = Math.min(Math.max(from + by + strip.scrolled.current - scrolledFrom, 0), last);
      x.setValue(at);
      onCarry(at);
    };
    const scrollAtEdge = () => {
      clearInterval(edging);
      const { strip, width } = now.current;
      const seen = from + by - scrolledFrom;
      const direction = seen < EDGE ? -1 : seen + width > strip.room - EDGE ? 1 : 0;
      if (direction === 0 || strip.furthest === 0) {
        return;
      }
      edging = setInterval(() => {
        const next = strip.scrolled.current + direction * SCROLLS_BY;
        strip.scrollTo(Math.min(Math.max(next, 0), strip.furthest));
        follow();
      }, SCROLLS_EVERY_MS);
    };
    const end = () => {
      clearInterval(edging);
      isHeld = false;
      now.current.onDrop(at);
    };
    const { panHandlers } = PanResponder.create({
      // Another touch, which has to rest for itself.
      onStartShouldSetPanResponderCapture: () => {
        isHeld = false;
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_event, { dx }) =>
        now.current.canDrag && Math.abs(dx) > DRAGS_AFTER && (!TOUCHED || isHeld),
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: () => {
        const { strip, onLift } = now.current;
        from = now.current.left;
        by = 0;
        at = from;
        scrolledFrom = strip.scrolled.current;
        x.stopAnimation();
        onLift();
      },
      onPanResponderMove: (_event, { dx }) => {
        by = dx;
        follow();
        scrollAtEdge();
      },
      onPanResponderRelease: (event, gesture) => {
        by = wentBy(event, gesture).dx;
        follow();
        end();
      },
      onPanResponderTerminate: end,
    });
    return {
      panHandlers,
      hold: () => {
        isHeld = true;
      },
      stop: () => clearInterval(edging),
    };
  }, [x]);
  useEffect(() => drag.stop, [drag]);

  return { x, panHandlers: drag.panHandlers, hold: drag.hold };
}
