import { useEffect } from "react";
import { Animated, StyleSheet, useAnimatedValue, type ViewStyle } from "react-native";
import { TOUCHED } from "../platform.ts";
import { type Color, fade } from "../theme/color.ts";
import { FADES, useMove } from "./motion.tsx";

const LIGHTS_MS = 150;

/** What is behind a thing that is pressed, and goes over to another color under the pointer. */
export function Fill({
  isLit,
  rest,
  lit,
  style,
}: {
  readonly isLit: boolean;
  readonly rest: Color | undefined;
  readonly lit: Color;
  readonly style: Pick<ViewStyle, "borderRadius" | "borderTopLeftRadius" | "borderTopRightRadius">;
}) {
  const move = useMove();
  const shown = useAnimatedValue(isLit ? 1 : 0);
  useEffect(() => {
    move(shown, isLit ? 1 : 0, {
      duration: TOUCHED ? 0 : LIGHTS_MS,
      easing: FADES,
      isLaidOut: true,
    });
  }, [isLit, move, shown]);
  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        style,
        {
          backgroundColor: shown.interpolate({
            inputRange: [0, 1],
            outputRange: [rest ?? fade(lit, 0), lit],
          }),
        },
      ]}
    />
  );
}
