import type { Act } from "@aperture-browser/workbench-core";
import type { ReactNode, Ref } from "react";
import { StyleSheet } from "react-native";
import { type Color, fade, mix } from "../theme/color.ts";
import { SIZES } from "../theme/sizes.ts";
import { type Theme, useTheme } from "../theme/theme.tsx";
import { Icon, type IconName } from "./icon.tsx";
import { Press, type PressProps } from "./press.tsx";
import type { ViewRef } from "./surface.tsx";
import { OFF, Text } from "./text.tsx";
import { Tooltip } from "./tooltip.tsx";

export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive";

interface Look {
  readonly rest: Color | undefined;
  readonly active: Color;
  readonly text: Color;
  readonly border?: Color | undefined;
}

const lookOf = (variant: ButtonVariant, { colors, isDark }: Theme): Look => {
  switch (variant) {
    case "default": {
      return {
        rest: colors.primary,
        active: fade(colors.primary, 0.8),
        text: colors.primaryForeground,
      };
    }
    case "outline": {
      return {
        rest: isDark ? fade(colors.input, 0.3) : colors.background,
        active: isDark ? fade(colors.input, 0.5) : colors.muted,
        text: colors.foreground,
        border: isDark ? colors.input : colors.border,
      };
    }
    case "secondary": {
      return {
        rest: colors.secondary,
        active: mix(colors.secondary, colors.foreground, 0.05),
        text: colors.secondaryForeground,
      };
    }
    case "ghost": {
      return {
        rest: undefined,
        active: isDark ? fade(colors.muted, 0.5) : colors.muted,
        text: colors.foreground,
      };
    }
    case "destructive": {
      return {
        rest: fade(colors.destructive, isDark ? 0.2 : 0.1),
        active: fade(colors.destructive, isDark ? 0.3 : 0.2),
        text: colors.destructive,
      };
    }
  }
};

const lookOff = ({ rest, active, text, border }: Look): Look => ({
  rest: rest && fade(rest, OFF),
  active,
  text: fade(text, OFF),
  border: border && fade(border, OFF),
});

interface ButtonBase extends Pick<PressProps, "onLongPress" | "pointer" | "slop" | "state"> {
  readonly ref?: Ref<ViewRef> | undefined;
  readonly variant?: ButtonVariant | undefined;
  readonly isOpen?: boolean | undefined;
  readonly onPress: Act;
}

export interface ButtonProps extends ButtonBase {
  readonly title: string;
  readonly icon?: IconName | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly isRound?: boolean | undefined;
}

export function Button({
  title,
  icon,
  size = "sm",
  variant = "default",
  isOpen = false,
  isRound = false,
  ...press
}: ButtonProps) {
  const theme = useTheme();
  const enabled = lookOf(variant, theme);
  const look = press.onPress === undefined ? lookOff(enabled) : enabled;
  const height = size === "xs" ? SIZES.small : SIZES.button;
  return (
    <Press
      {...press}
      label={title}
      state={{ ...press.state, expanded: isOpen ? true : press.state?.expanded }}
      fill={{
        rest: look.rest,
        lit: look.active,
        isOn: isOpen,
        radius: isRound ? height / 2 : theme.radii.md,
      }}
      style={() => [
        styles.button,
        {
          borderColor: look.border ?? "transparent",
          borderRadius: isRound ? height / 2 : theme.radii.md,
          height,
          paddingHorizontal: size === "xs" ? 8 : 10,
        },
      ]}
    >
      {icon === undefined ? null : (
        <Icon name={icon} color={look.text} size={size === "xs" ? 12 : 14} />
      )}
      <Text color={look.text} lines={1} size={size === "xs" ? "xs" : "sm"} weight="500">
        {title}
      </Text>
    </Press>
  );
}

export interface IconButtonProps extends ButtonBase {
  readonly label: string;
  readonly icon?: IconName | undefined;
  readonly children?: ReactNode;
  readonly color?: Color | undefined;
  readonly size?: number | undefined;
  readonly iconSize?: number | undefined;
  readonly isRound?: boolean | undefined;
  readonly hidesLabel?: boolean | undefined;
}

export function IconButton({
  label,
  icon,
  children,
  color,
  size = SIZES.button,
  iconSize = 16,
  variant = "ghost",
  isOpen = false,
  isRound = false,
  hidesLabel = false,
  ...press
}: IconButtonProps) {
  const theme = useTheme();
  const look = lookOf(variant, theme);
  const shown = color ?? look.text;
  return (
    // The button stays the same one as it opens something: a press may still be on it.
    <Tooltip isOff={hidesLabel || isOpen} label={label}>
      <Press
        {...press}
        label={label}
        state={{ ...press.state, expanded: isOpen ? true : press.state?.expanded }}
        fill={{
          rest: look.rest,
          lit: look.active,
          isOn: isOpen,
          radius: isRound ? size / 2 : theme.radii.md,
        }}
        style={() => [
          styles.icon,
          {
            borderRadius: isRound ? size / 2 : theme.radii.md,
            height: size,
            width: size,
          },
        ]}
      >
        {icon === undefined ? null : (
          <Icon
            name={icon}
            color={press.onPress === undefined ? fade(shown, OFF) : shown}
            size={iconSize}
          />
        )}
        {children}
      </Press>
    </Tooltip>
  );
}

const styles = StyleSheet.create({
  button: { borderWidth: 1, gap: 4, justifyContent: "center" },
  icon: { justifyContent: "center" },
});
