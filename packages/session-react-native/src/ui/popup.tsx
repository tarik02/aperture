import type { ReactNode } from "react";
import { type StyleProp, StyleSheet, type ViewProps, type ViewStyle } from "react-native";
import { fade } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import type { Floating } from "./floating.ts";
import { FadingView, type Shift } from "./floats.tsx";

export interface PopupProps extends Pick<
  ViewProps,
  "accessibilityRole" | "accessibilityLabel" | "onPointerEnter"
> {
  readonly floating: Floating;
  readonly style?: StyleProp<ViewStyle>;
  readonly isInert?: boolean | undefined;
  readonly duration?: number | undefined;
  readonly shift?: Shift | undefined;
  readonly children: ReactNode;
}

export function Popup({
  floating,
  style,
  isInert = false,
  duration,
  shift,
  children,
  ...view
}: PopupProps) {
  const { colors, radii } = useTheme();
  return (
    <FadingView
      {...view}
      ref={floating.ref}
      duration={duration}
      shift={shift}
      isPlaced={floating.isPlaced}
      pointerEvents={isInert ? "none" : "auto"}
      style={[
        styles.popup,
        {
          backgroundColor: colors.popover,
          borderColor: fade(colors.foreground, 0.1),
          borderRadius: radii.lg,
        },
        style,
        floating.style,
      ]}
      onLayout={floating.onLayout}
    >
      {children}
    </FadingView>
  );
}

const styles = StyleSheet.create({
  popup: {
    borderWidth: 1,
    boxShadow: "0 4px 6px rgba(0, 0, 0, 0.1), 0 2px 4px rgba(0, 0, 0, 0.1)",
  },
});
