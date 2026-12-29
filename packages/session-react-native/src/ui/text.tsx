import type { ReactNode } from "react";
import { type StyleProp, StyleSheet, Text as NativeText, type TextStyle } from "react-native";
import { type Color, fade } from "../theme/color.ts";
import { type Tokens, useTheme } from "../theme/theme.tsx";

export interface TextProps {
  readonly size?: keyof typeof SCALE | undefined;
  readonly tone?: keyof Tokens | undefined;
  readonly color?: Color | undefined;
  readonly isOff?: boolean | undefined;
  readonly weight?: "400" | "500" | "600" | undefined;
  readonly isMono?: boolean | undefined;
  readonly lines?: number | undefined;
  readonly style?: StyleProp<TextStyle>;
  readonly children: ReactNode;
}

const SCALE = {
  tiny: { fontSize: 10, lineHeight: 14 },
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 14, lineHeight: 20 },
  row: { fontSize: 15, lineHeight: 20 },
  base: { fontSize: 16, lineHeight: 24 },
} as const;

export const OFF = 0.5;

export function Text({
  size = "sm",
  tone = "foreground",
  color,
  isOff = false,
  weight = "400",
  isMono = false,
  lines,
  style,
  children,
}: TextProps) {
  const { colors, fonts } = useTheme();
  const shown = color ?? colors[tone];
  return (
    <NativeText
      numberOfLines={lines}
      style={[
        styles.text,
        SCALE[size],
        {
          color: isOff ? fade(shown, OFF) : shown,
          fontFamily: isMono ? fonts.mono : fonts.sans,
          fontWeight: weight,
        },
        style,
      ]}
    >
      {children}
    </NativeText>
  );
}

const styles = StyleSheet.create({
  text: { includeFontPadding: false, textAlignVertical: "center" },
});
