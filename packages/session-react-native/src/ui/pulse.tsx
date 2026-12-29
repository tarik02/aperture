import { type ReactNode, useEffect } from "react";
import { Animated, Easing, type StyleProp, useAnimatedValue, type ViewStyle } from "react-native";
import { useStill } from "./motion.tsx";

const HALF_MS = 1000;
const PINGS_MS = 1000;

export function Pulse({
  isOn = true,
  style,
  children,
}: {
  readonly isOn?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly children?: ReactNode;
}) {
  const isStill = useStill();
  const shown = useAnimatedValue(1);
  useEffect(() => {
    if (!isOn || isStill) {
      shown.setValue(1);
      return undefined;
    }
    const to = (toValue: number) =>
      Animated.timing(shown, {
        toValue,
        duration: HALF_MS,
        easing: Easing.bezier(0.4, 0, 0.6, 1),
        useNativeDriver: true,
      });
    const pulsing = Animated.loop(Animated.sequence([to(0.5), to(1)]));
    pulsing.start();
    return () => pulsing.stop();
  }, [isOn, isStill, shown]);
  return <Animated.View style={[style, { opacity: shown }]}>{children}</Animated.View>;
}

/** Grows and goes again and again, behind what asks to be seen. */
export function Ping({ style }: { readonly style: StyleProp<ViewStyle> }) {
  const isStill = useStill();
  const gone = useAnimatedValue(0);
  useEffect(() => {
    if (isStill) {
      return undefined;
    }
    const pinging = Animated.loop(
      Animated.timing(gone, {
        toValue: 1,
        duration: PINGS_MS,
        easing: Easing.bezier(0, 0, 0.2, 1),
        useNativeDriver: true,
      }),
    );
    pinging.start();
    return () => pinging.stop();
  }, [gone, isStill]);
  return isStill ? null : (
    <Animated.View
      style={[
        style,
        {
          opacity: gone.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
          transform: [{ scale: gone.interpolate({ inputRange: [0, 1], outputRange: [1, 2] }) }],
        },
      ]}
    />
  );
}
