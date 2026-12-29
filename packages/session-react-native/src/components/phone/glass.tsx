import type { ReactNode } from "react";
import { useEffect } from "react";
import {
  Animated,
  type GestureResponderHandlers,
  type StyleProp,
  StyleSheet,
  useAnimatedValue,
  View,
  type ViewStyle,
} from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { move } from "../../ui/motion.ts";
import type { Side } from "../../ui/side.ts";
import { useSurface } from "../../ui/surface.tsx";

const COMES_MS = 300;

/** What the bar and its mark are made of; nothing blurs a video that is below it. */
export function Glass({
  handlers,
  style,
  children,
}: {
  readonly handlers?: GestureResponderHandlers | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View
      {...handlers}
      style={[
        styles.glass,
        {
          backgroundColor: fade(colors.background, 0.94),
          boxShadow: `0 0 0 1px ${fade(colors.foreground, 0.1)}, 0 6px 12px rgba(0, 0, 0, 0.12)`,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** Comes in over the picture from the bar's edge, and goes to it. */
export function Comes({
  isThere,
  side,
  from,
  style,
  children,
}: {
  readonly isThere: boolean;
  readonly side: Side;
  readonly from: number;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}) {
  const { isStill } = useSurface();
  const shown = useAnimatedValue(isThere ? 1 : 0);
  useEffect(
    () => move(shown, { to: isThere ? 1 : 0, duration: COMES_MS, isStill }),
    [isThere, isStill, shown],
  );
  const away = shown.interpolate({
    inputRange: [0, 1],
    outputRange: [side === "left" ? -from : from, 0],
  });
  return (
    <Animated.View
      aria-hidden={!isThere}
      pointerEvents={isThere ? "box-none" : "none"}
      style={[
        styles.over,
        style,
        {
          opacity: shown,
          transform: [side === "bottom" ? { translateY: away } : { translateX: away }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  glass: { alignItems: "center", borderRadius: 24 },
  over: { alignItems: "center", position: "absolute" },
});
