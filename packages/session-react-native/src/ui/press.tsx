import type { Act } from "@aperture-browser/workbench-core";
import { type ReactNode, type Ref, useState } from "react";
import {
  type AccessibilityRole,
  type AccessibilityState,
  Pressable,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from "react-native";
import type { ViewRef } from "./surface.tsx";

export interface PressState {
  readonly isHovered: boolean;
  readonly isPressed: boolean;
  readonly isOff: boolean;
}

export interface PressProps {
  readonly ref?: Ref<ViewRef> | undefined;
  readonly label: string;
  readonly role?: AccessibilityRole | undefined;
  readonly state?: AccessibilityState | undefined;
  readonly onPress: Act;
  readonly onLongPress?: (() => void) | undefined;
  readonly onPressOut?: (() => void) | undefined;
  readonly onHover?: ((isHovered: boolean) => void) | undefined;
  readonly keepsKeyboard?: boolean | undefined;
  readonly slop?: number | undefined;
  readonly style?: ((state: PressState) => StyleProp<ViewStyle>) | undefined;
  readonly children: ReactNode | ((state: PressState) => ReactNode);
}

export function Press({
  ref,
  label,
  role = "button",
  state,
  onPress,
  onLongPress,
  onPressOut,
  onHover,
  keepsKeyboard = false,
  slop,
  style,
  children,
}: PressProps) {
  const [isOver, setOver] = useState(false);
  const isOff = onPress === undefined;
  const stateOf = (isPressed: boolean): PressState => ({
    isHovered: isOver && !isOff,
    isPressed,
    isOff,
  });
  const over = (isNow: boolean) => () => {
    setOver(isNow);
    onHover?.(isNow);
  };
  return (
    <Pressable
      ref={ref}
      accessibilityLabel={label}
      accessibilityRole={role}
      accessibilityState={{ ...state, disabled: isOff }}
      delayLongPress={HELD_MS}
      disabled={isOff}
      focusable={!keepsKeyboard}
      hitSlop={slop}
      style={({ pressed }) => [styles.press, style?.(stateOf(pressed))]}
      onHoverIn={over(true)}
      onHoverOut={over(false)}
      onLongPress={onLongPress}
      onPress={onPress}
      onPressOut={onPressOut}
    >
      {typeof children === "function" ? ({ pressed }) => children(stateOf(pressed)) : children}
    </Pressable>
  );
}

export const HELD_MS = 350;

const styles = StyleSheet.create({
  press: { alignItems: "center", flexDirection: "row" },
});
