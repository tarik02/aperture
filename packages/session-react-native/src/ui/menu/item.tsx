import type { Act } from "@aperture-browser/workbench-core";
import type { ReactNode, Ref } from "react";
import { type AccessibilityRole, type AccessibilityState, StyleSheet, View } from "react-native";
import { type Color, fade } from "../../theme/color.ts";
import { SIZES } from "../../theme/sizes.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Icon, type IconName } from "../icon.tsx";
import { Press } from "../press.tsx";
import type { ViewRef } from "../surface.tsx";
import { OFF, Text } from "../text.tsx";
import { type MenuRow, useMenuRoot, useMenuRow } from "./level.ts";

export interface RowLook {
  readonly title: string;
  readonly detail?: string | undefined;
  readonly icon?: IconName | undefined;
  readonly iconColor?: Color | undefined;
  readonly picture?: ReactNode;
  readonly value?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly isDestructive?: boolean | undefined;
}

interface MenuRowFaceProps extends RowLook {
  readonly ref?: Ref<ViewRef> | undefined;
  readonly row: MenuRow;
  readonly role?: AccessibilityRole | undefined;
  readonly state?: AccessibilityState | undefined;
  readonly mark?: IconName | "none" | undefined;
  readonly onPress: Act;
}

export function MenuRowFace({
  ref,
  row: { isHighlighted, isOpen, point },
  title,
  detail,
  icon,
  iconColor,
  picture,
  value,
  shortcut,
  isDestructive = false,
  role = "menuitem",
  state,
  mark,
  onPress,
}: MenuRowFaceProps) {
  const { colors, radii, isDark } = useTheme();
  const { isSheet } = useMenuRoot();
  const isOff = onPress === undefined;
  const text = isDestructive ? colors.destructive : colors.popoverForeground;
  const lit = isDestructive ? fade(colors.destructive, isDark ? 0.2 : 0.1) : colors.accent;
  const iconSize = isSheet ? 20 : 16;
  const iconTone = isOff ? fade(iconColor ?? text, OFF) : (iconColor ?? text);

  return (
    <Press
      ref={ref}
      keepsKeyboard
      label={value === undefined ? title : `${title}, ${value}`}
      role={role}
      state={state}
      style={({ isPressed }) => [
        isSheet ? styles.sheetRow : [styles.row, { minHeight: SIZES.row }],
        {
          backgroundColor: isPressed || isHighlighted || isOpen ? lit : undefined,
          borderRadius: isSheet ? radii.lg : radii.md,
        },
      ]}
      onHover={(isHovered) => {
        if (isHovered && !isSheet) {
          point();
        }
      }}
      onPress={onPress}
    >
      {picture}
      {icon === undefined ? null : <Icon name={icon} color={iconTone} size={iconSize} />}
      <View style={value === undefined ? styles.titles : styles.name}>
        <Text color={text} isOff={isOff} lines={1} size={isSheet ? "row" : "sm"}>
          {title}
        </Text>
        {detail === undefined ? null : (
          <Text isOff={isOff} size="xs" tone="mutedForeground">
            {detail}
          </Text>
        )}
      </View>
      {value === undefined ? null : (
        <Text
          isOff={isOff}
          lines={1}
          size={isSheet ? "row" : "sm"}
          style={styles.value}
          tone="mutedForeground"
        >
          {value}
        </Text>
      )}
      {shortcut === undefined ? null : (
        <Text isOff={isOff} size="xs" style={styles.shortcut} tone="mutedForeground">
          {shortcut}
        </Text>
      )}
      {mark === undefined ? null : (
        <View style={{ width: iconSize }}>
          {mark === "none" ? null : <Icon name={mark} color={iconTone} size={iconSize} />}
        </View>
      )}
    </Press>
  );
}

interface MenuRowViewProps extends Omit<MenuRowFaceProps, "ref" | "row"> {}

function MenuRowView(props: MenuRowViewProps) {
  const { onPress } = props;
  const row = useMenuRow({
    isOff: onPress === undefined,
    opens: false,
    choose: () => onPress?.(),
  });
  return <MenuRowFace {...props} row={row} />;
}

export interface MenuItemProps extends RowLook {
  /** It is shown as one that does nothing now without. */
  readonly onPress: Act;
  /** The menu stays open. */
  readonly stays?: boolean | undefined;
}

export function MenuItem({ onPress, stays = false, ...row }: MenuItemProps) {
  const { close } = useMenuRoot();
  return (
    <MenuRowView
      {...row}
      onPress={
        onPress === undefined
          ? undefined
          : () => {
              if (!stays) {
                close();
              }
              onPress();
            }
      }
    />
  );
}

export interface MenuCheckboxItemProps extends RowLook {
  readonly isChecked: boolean;
  readonly onChange: ((isChecked: boolean) => void) | undefined;
}

export function MenuCheckboxItem({ isChecked, onChange, ...row }: MenuCheckboxItemProps) {
  return (
    <MenuRowView
      {...row}
      onPress={onChange === undefined ? undefined : () => onChange(!isChecked)}
      mark={isChecked ? "check" : "none"}
      role="checkbox"
      state={{ checked: isChecked }}
    />
  );
}

export interface MenuChoice<Value> {
  readonly value: Value;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly isOff?: boolean | undefined;
}

export interface MenuRadioGroupProps<Value> {
  readonly label: string;
  readonly choices: readonly MenuChoice<Value>[];
  readonly value: Value | undefined;
  readonly onChoose: (value: Value) => void;
  readonly closes?: boolean | undefined;
}

export function MenuRadioGroup<Value extends string | number | undefined>({
  label,
  choices,
  value: chosen,
  onChoose,
  closes = false,
}: MenuRadioGroupProps<Value>) {
  const { close } = useMenuRoot();
  return (
    <View accessibilityLabel={label} accessibilityRole="radiogroup">
      {choices.map(({ value, title, detail, isOff = false }) => (
        <MenuRowView
          key={title}
          onPress={
            isOff
              ? undefined
              : () => {
                  if (closes) {
                    close();
                  }
                  onChoose(value);
                }
          }
          detail={detail}
          mark={value === chosen ? "check" : "none"}
          role="radio"
          state={{ checked: value === chosen }}
          title={title}
        />
      ))}
    </View>
  );
}

export function MenuLabel({
  title,
  detail,
  children,
}: {
  readonly title: string;
  readonly detail?: string | undefined;
  readonly children?: ReactNode;
}) {
  const { isSheet } = useMenuRoot();
  return (
    <View style={isSheet ? styles.sheetLabel : styles.label}>
      <View style={styles.titles}>
        <Text lines={1} size="xs" tone="mutedForeground" weight="500">
          {title}
        </Text>
        {detail === undefined ? null : (
          <Text size="xs" tone="popoverForeground">
            {detail}
          </Text>
        )}
      </View>
      {children}
    </View>
  );
}

export function MenuSeparator() {
  const { colors } = useTheme();
  return <View style={[styles.line, { backgroundColor: colors.border }]} />;
}

const styles = StyleSheet.create({
  row: { gap: 6, paddingHorizontal: 6, paddingVertical: 4 },
  sheetRow: { gap: 12, minHeight: 44, paddingHorizontal: 12, paddingVertical: 4 },
  titles: { flexGrow: 1, flexShrink: 1 },
  name: { flexGrow: 1, flexShrink: 0 },
  value: { flexShrink: 1, marginLeft: 6 },
  shortcut: { marginLeft: 12 },
  label: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  sheetLabel: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    paddingBottom: 4,
    paddingHorizontal: 12,
    paddingTop: 12,
  },
  line: { height: 1, marginHorizontal: -4, marginVertical: 4 },
});
