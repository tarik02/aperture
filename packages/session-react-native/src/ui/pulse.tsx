import { type ReactNode, useEffect } from "react";
import { Animated, Easing, type StyleProp, useAnimatedValue, type ViewStyle } from "react-native";

const HALF_MS = 1000;

export function Pulse({
  isOn = true,
  style,
  children,
}: {
  readonly isOn?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly children?: ReactNode;
}) {
  const shown = useAnimatedValue(1);
  useEffect(() => {
    if (!isOn) {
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
  }, [isOn, shown]);
  return <Animated.View style={[style, { opacity: shown }]}>{children}</Animated.View>;
}
