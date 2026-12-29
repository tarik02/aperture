import { createContext, type ReactNode, use, useCallback, useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, type EasingFunction } from "react-native";

/** As a sheet of a phone's own moves. */
export const SLIDES = Easing.bezier(0.32, 0.72, 0, 1);
export const SETTLES = Easing.bezier(0.25, 1, 0.5, 1);
export const FADES = Easing.bezier(0.25, 0.1, 0.25, 1);
export const EVENLY: EasingFunction = (at) => at;

const StillContext = createContext(false);

/** Whether the person asked the system for less motion. */
export const useStill = (): boolean => use(StillContext);

export function MotionProvider({ children }: { readonly children: ReactNode }) {
  const [isStill, setStill] = useState(false);
  useEffect(() => {
    const listening = AccessibilityInfo.addEventListener("reduceMotionChanged", setStill);
    void AccessibilityInfo.isReduceMotionEnabled().then(setStill);
    return () => listening.remove();
  }, []);
  return <StillContext value={isStill}>{children}</StillContext>;
}

export interface MoveOptions {
  readonly duration: number;
  readonly easing?: EasingFunction | undefined;
  /** For a size, a margin or a color, and for a place that has to be measured as it is seen. */
  readonly isLaidOut?: boolean | undefined;
  readonly onDone?: (() => void) | undefined;
}

export type Move = (value: Animated.Value, to: number, options: MoveOptions) => void;

/** Moves values over a time, or at once for who asked for less motion. */
export function useMove(): Move {
  const isStill = useStill();
  return useCallback(
    (value, to, { duration, easing = SLIDES, isLaidOut = false, onDone }) => {
      if (isStill) {
        value.setValue(to);
        onDone?.();
        return;
      }
      Animated.timing(value, {
        toValue: to,
        duration,
        easing,
        useNativeDriver: !isLaidOut,
      }).start(({ finished }) => {
        if (finished) {
          onDone?.();
        }
      });
    },
    [isStill],
  );
}
