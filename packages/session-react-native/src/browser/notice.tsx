import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Icon, type IconName } from "./icon.tsx";
import { IconButton, TextButton } from "./press.tsx";
import { SIZES, useColors } from "./theme.ts";

/** Something that can be done about what a notice says. */
export interface Action {
  readonly name: string;
  readonly act: () => void;
}

export interface NoticeProps {
  /** What it is about; something that goes on when left out. */
  readonly icon?: IconName | undefined;
  readonly text: string;
  /** The first one is the one that is most likely wanted. */
  readonly actions?: readonly Action[] | undefined;
  /** Puts it away, where that is nothing but that. */
  readonly onClose?: (() => void) | undefined;
}

/** A card over the picture's foot. The page keeps its size as one comes and goes. */
export function Notice({ icon, text, actions = [], onClose }: NoticeProps) {
  const colors = useColors();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}
    >
      <View style={styles.said}>
        {icon === undefined ? (
          <ActivityIndicator color={colors.faint} size="small" />
        ) : (
          <Icon name={icon} color={colors.faint} size={SIZES.icon - 2} />
        )}
        <Text numberOfLines={4} style={[styles.text, { color: colors.text }]}>
          {text}
        </Text>
      </View>
      {actions.length === 0 ? null : (
        <View style={styles.actions}>
          {actions.map(({ name, act }, at) => (
            <TextButton key={name} name={name} isMain={at === 0} onPress={act} />
          ))}
        </View>
      )}
      {onClose === undefined ? null : <IconButton name="Close" icon="close" onPress={onClose} />}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignItems: "center",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.14)",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "flex-end",
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  // What is beside it goes below it where the text needs the room.
  said: {
    alignItems: "center",
    flexBasis: 180,
    flexDirection: "row",
    flexGrow: 1,
    flexShrink: 1,
    gap: 10,
    paddingVertical: 8,
  },
  text: { flex: 1, fontSize: SIZES.small + 1, lineHeight: 19 },
  actions: { flexDirection: "row", gap: 8, paddingVertical: 4 },
});
