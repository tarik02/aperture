import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, type EasingFunction } from "react-native";

export function useReducedMotion(): boolean {
  const [isReduced, setReduced] = useState(false);
  useEffect(() => {
    const listening = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced);
    return () => listening.remove();
  }, []);
  return isReduced;
}

/** As a sheet of a phone's own moves. */
export const SLIDES = Easing.bezier(0.32, 0.72, 0, 1);
export const FADES = Easing.bezier(0.25, 0.1, 0.25, 1);

export interface Move {
  readonly to: number;
  readonly duration: number;
  readonly easing?: EasingFunction | undefined;
  readonly isStill: boolean;
  readonly onDone?: (() => void) | undefined;
}

export const move = (
  value: Animated.Value,
  { to, duration, easing = SLIDES, isStill, onDone }: Move,
): void => {
  if (isStill) {
    value.setValue(to);
    onDone?.();
    return;
  }
  Animated.timing(value, { toValue: to, duration, easing, useNativeDriver: true }).start(
    ({ finished }) => {
      if (finished) {
        onDone?.();
      }
    },
  );
};
