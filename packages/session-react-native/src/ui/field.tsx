import { useState } from "react";
import { type InputModeOptions, StyleSheet, TextInput } from "react-native";
import { TOUCHED } from "../platform.ts";
import { fade } from "../theme/color.ts";
import { SIZES } from "../theme/sizes.ts";
import { useTheme } from "../theme/theme.tsx";
import { useKeyboardGivenBack } from "./keyboard.ts";

export interface FieldProps {
  readonly label: string;
  readonly value: string;
  readonly inputMode?: InputModeOptions | undefined;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: (() => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
}

export function Field({ label, value, inputMode, onChange, onSubmit, onEscape }: FieldProps) {
  const { colors, radii, fonts, isDark } = useTheme();
  const [isFocused, setFocused] = useState(false);
  const keyboard = useKeyboardGivenBack();
  return (
    <TextInput
      selectTextOnFocus
      accessibilityLabel={label}
      autoComplete="off"
      autoCorrect={false}
      inputMode={inputMode}
      style={[
        styles.field,
        {
          backgroundColor: isDark ? fade(colors.input, 0.3) : undefined,
          borderColor: isFocused ? colors.ring : colors.input,
          borderRadius: radii.lg,
          boxShadow: isFocused ? `0 0 0 3px ${fade(colors.ring, 0.5)}` : undefined,
          color: colors.foreground,
          fontFamily: fonts.sans,
        },
      ]}
      value={value}
      onBlur={() => {
        setFocused(false);
        keyboard.lost();
      }}
      onChangeText={onChange}
      onFocus={() => {
        setFocused(true);
        keyboard.got();
      }}
      onKeyPress={({ nativeEvent }) => {
        if (nativeEvent.key === "Escape") {
          onEscape?.();
        }
      }}
      onSubmitEditing={onSubmit}
    />
  );
}

const styles = StyleSheet.create({
  field: {
    borderWidth: 1,
    flexGrow: 1,
    flexShrink: 1,
    fontSize: TOUCHED ? 16 : 14,
    height: SIZES.button,
    includeFontPadding: false,
    minWidth: 0,
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
});
