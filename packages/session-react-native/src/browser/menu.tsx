import { StyleSheet, Text, View } from "react-native";
import { Icon, type IconName } from "./icon.tsx";
import { Press } from "./press.tsx";
import { SIZES, useColors } from "./theme.ts";

export interface MenuItem {
  readonly name: string;
  readonly icon: IconName;
  readonly act: () => void;
  readonly disabled?: boolean | undefined;
  /** It is on, for one that is turned on and off. */
  readonly isOn?: boolean | undefined;
}

export interface MenuItemsProps {
  readonly items: readonly MenuItem[];
  /** Called once one was chosen. */
  readonly onDone: () => void;
}

/** The rows of a menu, wherever it is shown. */
export function MenuItems({ items, onDone }: MenuItemsProps) {
  const colors = useColors();
  return items.map(({ name, icon, act, disabled, isOn }) => (
    <Press
      key={name}
      name={name}
      role="menuitem"
      state={isOn === undefined ? undefined : { checked: isOn }}
      disabled={disabled}
      style={styles.row}
      onPress={() => {
        act();
        onDone();
      }}
    >
      <Icon name={icon} color={colors.faint} size={SIZES.icon - 2} />
      <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
        {name}
      </Text>
      {isOn === true ? <Icon name="check" color={colors.text} size={SIZES.icon - 2} /> : null}
    </Press>
  ));
}

/** What is done most, in one row: each its icon over its name. */
export function QuickItems({ items, onDone }: MenuItemsProps) {
  const colors = useColors();
  return (
    <View style={styles.quick}>
      {items.map(({ name, icon, act, disabled }) => (
        <Press
          key={name}
          name={name}
          role="menuitem"
          disabled={disabled}
          style={[styles.one, { backgroundColor: colors.fill }]}
          onPress={() => {
            act();
            onDone();
          }}
        >
          <Icon name={icon} color={colors.text} />
          <Text numberOfLines={1} style={[styles.under, { color: colors.text }]}>
            {name}
          </Text>
        </Press>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { borderRadius: 8, gap: 12, height: SIZES.row, paddingHorizontal: 12 },
  name: { flex: 1, fontSize: SIZES.text, includeFontPadding: false },
  quick: { flexDirection: "row", gap: 8, paddingHorizontal: 8 },
  one: {
    borderRadius: 12,
    flex: 1,
    flexDirection: "column",
    gap: 6,
    height: 64,
    justifyContent: "center",
  },
  under: { fontSize: SIZES.small - 1, includeFontPadding: false },
});
