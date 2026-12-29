import { useMemo, useRef } from "react";
import { PanResponder, type PanResponderGestureState } from "react-native";
import type { Side } from "../../ui/side.ts";

const inwards = (side: Side, { dx, dy }: PanResponderGestureState) => {
  switch (side) {
    case "bottom": {
      return { by: -dy, along: dx };
    }
    case "left": {
      return { by: dx, along: dy };
    }
    case "right": {
      return { by: -dx, along: dy };
    }
  }
};

/** A swipe into the picture or out of it, which presses nothing of what it began on. */
export function useSwipe(side: Side, swiped: (isInward: boolean) => void, after: number) {
  const now = useRef({ side, swiped });
  now.current = { side, swiped };
  return useMemo(() => {
    let isInward = false;
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_event, gesture) => {
        const { by, along } = inwards(now.current.side, gesture);
        isInward = by > 0;
        return Math.abs(by) >= after && Math.abs(by) > Math.abs(along);
      },
      onPanResponderGrant: () => now.current.swiped(isInward),
      onPanResponderTerminationRequest: () => false,
    }).panHandlers;
  }, [after]);
}
