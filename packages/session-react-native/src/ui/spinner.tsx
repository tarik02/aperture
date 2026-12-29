import { useEffect } from "react";
import { Animated, useAnimatedValue } from "react-native";
import type { Color } from "../theme/color.ts";
import { Icon } from "./icon.tsx";

const TURNS_MS = 1000;

export function Spinner({ size = 16, color }: { readonly size?: number; readonly color?: Color }) {
  const turn = useAnimatedValue(0);
  useEffect(() => {
    const turning = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: TURNS_MS,
        easing: (at) => at,
        useNativeDriver: true,
      }),
    );
    turning.start();
    return () => turning.stop();
  }, [turn]);

  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Icon name="loader" size={size} color={color} />
    </Animated.View>
  );
}
