import { type ReactNode, useState } from "react";
import {
  type AccessibilityRole,
  type AccessibilityState,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  type ViewStyle,
} from "react-native";
import { Icon, type IconName } from "./icon.tsx";
import { SIZES, useColors } from "./theme.ts";

export interface PressProps {
  /** What it does, for whoever does not see it. */
  readonly name: string;
  readonly role?: AccessibilityRole | undefined;
  readonly state?: AccessibilityState | undefined;
  readonly disabled?: boolean | undefined;
  /** What it stands in shows that the pointer is on it. */
  readonly isPlain?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
  readonly onPress: () => void;
}

/**
 * Anything that is pressed: it shows that a finger or the pointer is on it. What is in it
 * shows by its color whether it can be.
 */
export function Press({
  name,
  role = "button",
  state,
  disabled = false,
  isPlain = false,
  style,
  children,
  onPress,
}: PressProps) {
  const colors = useColors();
  const [isHovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityLabel={name}
      accessibilityRole={role}
      accessibilityState={{ ...state, disabled }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.press,
        style,
        !isPlain && (pressed || (isHovered && !disabled))
          ? { backgroundColor: colors.pressed }
          : undefined,
      ]}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={onPress}
    >
      {children}
    </Pressable>
  );
}

export interface IconButtonProps extends Omit<PressProps, "children" | "style"> {
  readonly icon: IconName;
  /** One of many alike, which is not to stand out. */
  readonly isFaint?: boolean | undefined;
}

export function IconButton({ icon, isFaint = false, ...props }: IconButtonProps) {
  const colors = useColors();
  const color = isFaint ? colors.faint : colors.text;
  return (
    <Press {...props} style={styles.icon}>
      <Icon
        name={icon}
        color={props.disabled === true ? colors.off : color}
        size={isFaint ? SIZES.icon - 4 : SIZES.icon}
      />
    </Press>
  );
}

export interface TextButtonProps extends Omit<PressProps, "children" | "style"> {
  readonly icon?: IconName | undefined;
  /** The one that is meant to be pressed, of several. */
  readonly isMain?: boolean | undefined;
}

export function TextButton({ icon, isMain = false, ...props }: TextButtonProps) {
  const colors = useColors();
  const enabled = isMain ? colors.onStrong : colors.text;
  const color = props.disabled === true ? colors.off : enabled;
  return (
    <Press
      {...props}
      style={[styles.text, { backgroundColor: isMain ? colors.strong : colors.fill }]}
    >
      {icon === undefined ? null : <Icon name={icon} color={color} size={SIZES.icon - 4} />}
      <Text numberOfLines={1} style={[styles.label, { color }]}>
        {props.name}
      </Text>
    </Press>
  );
}

const styles = StyleSheet.create({
  press: { alignItems: "center", flexDirection: "row" },
  icon: {
    borderRadius: SIZES.button / 2,
    height: SIZES.button,
    justifyContent: "center",
    width: SIZES.button,
  },
  text: {
    borderRadius: 8,
    gap: 6,
    height: SIZES.button - 8,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  label: { fontSize: SIZES.small + 1, fontWeight: "600", includeFontPadding: false },
});
