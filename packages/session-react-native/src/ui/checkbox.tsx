import { useRef } from "react";
import { StyleSheet } from "react-native";
import { TOUCHED } from "../platform.ts";
import { fade } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Icon } from "./icon.tsx";
import { Press } from "./press.tsx";

export interface CheckboxProps {
  readonly label: string;
  readonly isChecked: boolean | "mixed";
  /** `isRange` where Shift was held, for all from the last one to this. */
  readonly onChange: (isChecked: boolean, isRange: boolean) => void;
}

export function Checkbox({ label, isChecked, onChange }: CheckboxProps) {
  const { colors, isDark } = useTheme();
  const isRange = useRef(false);
  const isMarked = isChecked !== false;
  const rest = isDark ? fade(colors.input, 0.3) : undefined;
  return (
    <Press
      label={label}
      pointer={{
        onPointerDown: ({ nativeEvent }) => {
          isRange.current = nativeEvent.shiftKey;
        },
      }}
      role="checkbox"
      slop={TOUCHED ? 12 : 6}
      state={{ checked: isChecked }}
      style={() => [
        styles.box,
        {
          backgroundColor: isMarked ? colors.primary : rest,
          borderColor: isMarked ? colors.primary : colors.input,
        },
      ]}
      onPress={() => {
        onChange(isChecked !== true, isRange.current);
        isRange.current = false;
      }}
    >
      {isMarked ? (
        <Icon
          name={isChecked === "mixed" ? "minus" : "check"}
          color={colors.primaryForeground}
          size={14}
        />
      ) : null}
    </Press>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 4, borderWidth: 1, height: 16, justifyContent: "center", width: 16 },
});
