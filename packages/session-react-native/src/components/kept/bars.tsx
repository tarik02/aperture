import { type ReactNode, use, useEffect } from "react";
import {
  Animated,
  type StyleProp,
  StyleSheet,
  useAnimatedValue,
  type ViewStyle,
} from "react-native";
import { useOver } from "../../over.ts";
import { TOUCHED } from "../../platform.ts";
import { fade } from "../../theme/color.ts";
import { SIZES } from "../../theme/sizes.ts";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton, type IconButtonProps } from "../../ui/button.tsx";
import { KeyboardContext } from "../../ui/keyboard.ts";
import { FADES, useMove } from "../../ui/motion.tsx";
import type { PressProps } from "../../ui/press.tsx";
import { Spinner } from "../../ui/spinner.tsx";
import { useSaving } from "../../workbench/files.ts";

const FADES_MS = 200;

export const BAR_HEIGHT = TOUCHED ? 48 : 36;

export interface BarState {
  readonly isShown: boolean;
  readonly onOver: (isOver: boolean) => void;
}

/** Nearly opaque, as nothing blurs the picture below. */
export function Bar({
  isShown,
  onOver,
  style,
  children,
}: BarState & { readonly style: StyleProp<ViewStyle>; readonly children: ReactNode }) {
  const { colors } = useTheme();
  const move = useMove();
  const shown = useAnimatedValue(1);
  const over = useOver(onOver);
  useEffect(
    () => move(shown, isShown ? 1 : 0, { duration: FADES_MS, easing: FADES }),
    [isShown, move, shown],
  );
  return (
    <Animated.View
      aria-hidden={!isShown}
      pointerEvents={isShown ? "auto" : "none"}
      style={[
        styles.bar,
        { backgroundColor: fade(colors.background, 0.94), opacity: shown },
        style,
      ]}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
    >
      {children}
    </Animated.View>
  );
}

export const barButton = {
  iconSize: TOUCHED ? 18 : 12,
  size: SIZES.small,
} satisfies Partial<IconButtonProps>;

/** The keyboard is the player's again once something was pressed: Space would press it once more. */
export function useKeyboardAfterPress(): PressProps["pointer"] {
  const giveKeyboardBack = use(KeyboardContext);
  return TOUCHED ? undefined : { onPointerUp: giveKeyboardBack };
}

export function BarButton(button: Omit<IconButtonProps, "pointer" | "size" | "iconSize">) {
  return <IconButton {...barButton} {...button} pointer={useKeyboardAfterPress()} />;
}

export function SaveButton({ file, url }: { readonly file: string; readonly url?: string }) {
  const saving = useSaving(file, url);
  if (saving === undefined) {
    return null;
  }
  return (
    <BarButton
      icon={saving.isSaving ? undefined : "download"}
      label="Download"
      onPress={saving.act}
    >
      {saving.isSaving ? <Spinner size={barButton.iconSize} /> : null}
    </BarButton>
  );
}

const styles = StyleSheet.create({ bar: { left: 0, position: "absolute", right: 0 } });
