import {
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
import { Portal } from "./portal.tsx";
import { useSurface, type ViewRef } from "./surface.tsx";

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

export interface FadingViewProps extends ViewProps {
  readonly ref?: Ref<ViewRef> | undefined;
  readonly isPlaced: boolean;
}

export function FadingView({ isPlaced, pointerEvents, style, ...view }: FadingViewProps) {
  const { isShown, gone } = use(FloatedContext);
  const { isStill } = useSurface();
  const opacity = useAnimatedValue(0);
  const isSeen = isShown && isPlaced;
  const ended = useEffectEvent(() => {
    if (!isShown) {
      gone();
    }
  });
  useLayoutEffect(() => {
    if (isStill) {
      opacity.setValue(isSeen ? 1 : 0);
      ended();
      return;
    }
    Animated.timing(opacity, {
      toValue: isSeen ? 1 : 0,
      duration: FADES_MS,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        ended();
      }
    });
  }, [isSeen, isShown, isStill, opacity]);
  return (
    <Animated.View
      {...view}
      collapsable={false}
      pointerEvents={isShown ? pointerEvents : "none"}
      style={[style, { opacity }]}
    />
  );
}
