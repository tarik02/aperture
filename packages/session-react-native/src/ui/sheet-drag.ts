import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { PanResponder, type PanResponderGestureState, useAnimatedValue } from "react-native";
import { makeSpeed, wentBy } from "./finger.ts";
import { useMove } from "./motion.tsx";
import type { Side } from "./side.ts";

const COMES_MS = 450;
const GOES_MS = 400;
const BEGINS_AFTER = 6;
const FLUNG = 0.5;

export interface SheetDragOptions {
  readonly side: Side;
  readonly stops: readonly number[];
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onClosed: () => void;
}

const outward = (side: Side, { dx, dy }: Pick<PanResponderGestureState, "dx" | "dy">) => {
  switch (side) {
    case "bottom": {
      return { by: -dy, across: dx };
    }
    case "left": {
      return { by: dx, across: dy };
    }
    case "right": {
      return { by: -dx, across: dy };
    }
  }
};

const restsAt = (stops: readonly number[], seen: number, speed: number): number => {
  const all = [0, ...stops];
  if (speed > FLUNG) {
    return all.findIndex((one) => one > seen) === -1
      ? all.length - 1
      : all.findIndex((one) => one > seen);
  }
  if (speed < -FLUNG) {
    return Math.max(all.filter((one) => one < seen).length - 1, 0);
  }
  const away = all.map((one) => Math.abs(one - seen));
  return away.indexOf(Math.min(...away));
};

export function useSheetDrag(options: SheetDragOptions) {
  const { stops, isOpen } = options;
  const move = useMove();
  const seen = useAnimatedValue(0);
  const [stop, setStop] = useState(0);
  const [isDragged, setDragged] = useState(false);
  const isHeld = useRef(false);
  const last = stops.length - 1;
  const target = isOpen ? (stops[Math.min(stop, last)] ?? 0) : 0;
  const scrolls = options.side !== "bottom" || stop >= last;
  const now = useRef({ ...options, target, scrolls });
  now.current = { ...options, target, scrolls };

  const settle = useEffectEvent(() =>
    move(seen, target, {
      duration: isOpen ? COMES_MS : GOES_MS,
      onDone: () => {
        if (!isOpen) {
          options.onClosed();
        }
      },
    }),
  );
  useEffect(() => {
    if (!isDragged) {
      settle();
    }
  }, [target, isDragged, isOpen]);

  const { head, body } = useMemo(() => {
    let from = 0;
    const speed = makeSpeed();
    const makeHandlers = (canBegin: () => boolean) =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) => {
          const { by, across } = outward(now.current.side, gesture);
          return canBegin() && Math.abs(by) > BEGINS_AFTER && Math.abs(by) > Math.abs(across);
        },
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          speed.begin();
          from = now.current.target;
          seen.stopAnimation((value) => {
            from = value;
          });
          setDragged(true);
        },
        onPanResponderMove: (_event, gesture) => {
          const most = now.current.stops.at(-1) ?? 0;
          const { by } = outward(now.current.side, gesture);
          speed.add(by);
          seen.setValue(Math.min(Math.max(from + by, 0), most));
        },
        onPanResponderRelease: (event, gesture) => {
          const { by } = outward(now.current.side, wentBy(event, gesture));
          speed.add(by);
          const at = restsAt(now.current.stops, from + by, speed.now());
          setDragged(false);
          if (at === 0) {
            now.current.onClose();
          } else {
            setStop(at - 1);
          }
        },
        onPanResponderTerminate: () => setDragged(false),
      }).panHandlers;
    return {
      head: makeHandlers(() => true),
      // Where it scrolls it is the system's, which takes the finger for itself.
      body: makeHandlers(
        () => !isHeld.current && (now.current.side !== "bottom" || !now.current.scrolls),
      ),
    };
  }, [seen]);

  return { seen, head, body, scrolls, isHeld };
}
