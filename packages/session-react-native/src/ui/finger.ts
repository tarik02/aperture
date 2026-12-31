import type { GestureResponderEvent, PanResponderGestureState } from "react-native";

const OVER_MS = 80;

/** The gesture knows its last move only, and a busy phone tells few of them. */
export const wentBy = (
  { nativeEvent }: GestureResponderEvent,
  { x0, y0 }: PanResponderGestureState,
) => ({ dx: nativeEvent.pageX - x0, dy: nativeEvent.pageY - y0 });

export interface Speed {
  readonly begin: () => void;
  readonly add: (at: number) => void;
  readonly now: () => number;
}

export const makeSpeed = (): Speed => {
  let steps: readonly { readonly at: number; readonly time: number }[] = [];
  return {
    begin: () => {
      steps = [{ at: 0, time: performance.now() }];
    },
    add: (at) => {
      const time = performance.now();
      const lately = steps.filter((step) => time - step.time < OVER_MS);
      steps = [...(lately.length > 0 ? lately : steps.slice(-1)), { at, time }];
    },
    now: () => {
      const [first, last] = [steps[0], steps.at(-1)];
      return first === undefined || last === undefined || last.time === first.time
        ? 0
        : (last.at - first.at) / (last.time - first.time);
    },
  };
};
