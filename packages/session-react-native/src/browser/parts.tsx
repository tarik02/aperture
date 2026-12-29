import { Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";

const LIGHT = {
  back: "#ffffff",
  bar: "#f4f4f5",
  text: "#18181b",
  faint: "#71717a",
  line: "#e4e4e7",
};
const DARK = {
  back: "#09090b",
  bar: "#18181b",
  text: "#fafafa",
  faint: "#a1a1aa",
  line: "#27272a",
};

export const useColors = () => (useColorScheme() === "dark" ? DARK : LIGHT);

export interface PressProps {
  /** What it does, for whoever does not see it. */
  readonly name: string;
  /** What it shows; its name when left out. */
  readonly sign?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onPress: () => void;
}

export function Press({ name, sign = name, disabled = false, onPress }: PressProps) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityLabel={name}
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={6}
      style={styles.press}
      onPress={onPress}
    >
      <Text style={{ color: disabled ? colors.faint : colors.text }}>{sign}</Text>
    </Pressable>
  );
}

/** Something that can be done about what a notice says. */
export interface Action {
  readonly name: string;
  readonly act: () => void;
}

export interface NoticeProps {
  readonly text: string;
  readonly actions?: readonly Action[] | undefined;
}

export function Notice({ text, actions = [] }: NoticeProps) {
  const colors = useColors();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.notice, { backgroundColor: colors.bar, borderTopColor: colors.line }]}
    >
      <Text numberOfLines={3} style={[styles.said, { color: colors.text }]}>
        {text}
      </Text>
      {actions.map(({ name, act }) => (
        <Press key={name} name={name} onPress={act} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  press: { paddingHorizontal: 8, paddingVertical: 8 },
  notice: {
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  said: { flexGrow: 1, flexShrink: 1 },
});
