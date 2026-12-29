import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type Ref,
  use,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { Animated, useAnimatedValue, type ViewProps } from "react-native";
import { FADES, useMove } from "./motion.tsx";
import { Portal } from "./portal.tsx";
import type { ViewRef } from "./surface.tsx";

const FADES_MS = 100;

interface Floated {
  readonly isShown: boolean;
  readonly gone: () => void;
}

const FloatedContext = createContext<Floated>({ isShown: true, gone: () => undefined });

/** False while it fades: it is still there, and takes nothing any more. */
export const useIsShown = (): boolean => use(FloatedContext).isShown;

/** What floats over the workbench, there until its `FadingView` has faded. */
export function Floats({ children }: { readonly children: ReactNode }) {
  const isAround = useIsShown();
  const [last, setLast] = useState<ReactNode>(null);
  if (children !== null && children !== last) {
    setLast(children);
  }
  const isShown = isAround && children !== null;
  const floated = useMemo(() => ({ isShown, gone: () => setLast(null) }), [isShown]);
  return last === null ? null : (
    <Portal>
      <FloatedContext value={floated}>{last}</FloatedContext>
    </Portal>
  );
}

export interface FadingViewProps extends Omit<ViewProps, "style"> {
  readonly style?: ComponentProps<typeof Animated.View>["style"];
  readonly ref?: Ref<ViewRef> | undefined;
  readonly isPlaced: boolean;
  readonly duration?: number | undefined;
}

export function FadingView({
  isPlaced,
  duration = FADES_MS,
  pointerEvents,
  style,
  ...view
}: FadingViewProps) {
  const { isShown, gone } = use(FloatedContext);
  const move = useMove();
  const opacity = useAnimatedValue(0);
  const isSeen = isShown && isPlaced;
  const ended = useEffectEvent(() => {
    if (!isShown) {
      gone();
    }
  });
  useLayoutEffect(() => {
    move(opacity, isSeen ? 1 : 0, {
      duration,
      easing: FADES,
      onDone: () => ended(),
    });
  }, [isSeen, isShown, duration, move, opacity]);
  return (
    <Animated.View
      {...view}
      collapsable={false}
      pointerEvents={isShown ? pointerEvents : "none"}
      style={[style, { opacity }]}
    />
  );
}
