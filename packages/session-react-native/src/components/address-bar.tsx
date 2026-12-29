import { useAddress } from "@aperture-browser/workbench-core";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { useOver } from "../over.ts";
import { TOUCHED } from "../platform.ts";
import { fade } from "../theme/color.ts";
import { SIZES } from "../theme/sizes.ts";
import { useTheme } from "../theme/theme.tsx";
import { Fill } from "../ui/fill.tsx";
import { OFF } from "../ui/text.tsx";
import { useWorkbench } from "../workbench/context.tsx";

export function AddressBar() {
  const address = useAddress();
  const { addressRef, focusSession } = useWorkbench();
  const { colors, radii, fonts, isDark } = useTheme();
  const [isHovered, setHovered] = useState(false);
  const over = useOver(setHovered);
  const [isFocused, setFocused] = useState(false);
  const canType = address.navigates;
  const isLit = isHovered && canType && !isFocused;
  const rest = isDark ? fade(colors.input, 0.3) : undefined;
  const lit = isDark ? fade(colors.input, 0.2) : fade(colors.muted, 0.35);
  const color = isFocused ? colors.foreground : colors.mutedForeground;
  const leave = () => {
    if (TOUCHED) {
      addressRef.current?.blur();
    } else {
      focusSession();
    }
  };

  return (
    <View
      style={[
        styles.bar,
        {
          borderColor: isLit ? fade(colors.input, 0.5) : "transparent",
          borderRadius: radii.lg,
        },
        isFocused
          ? {
              borderColor: fade(colors.input, 0.7),
              boxShadow: `0 0 0 2px ${fade(colors.ring, 0.2)}`,
            }
          : undefined,
      ]}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
    >
      <Fill isLit={isLit} lit={lit} rest={rest} style={{ borderRadius: radii.lg - 1 }} />
      <TextInput
        ref={addressRef}
        selectTextOnFocus
        disableFullscreenUI
        accessibilityLabel="Address"
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        editable={canType}
        inputMode="url"
        placeholder="URL"
        placeholderTextColor={colors.mutedForeground}
        returnKeyType="go"
        spellCheck={false}
        style={[
          styles.field,
          { color: canType ? color : fade(color, OFF), fontFamily: fonts.mono },
        ]}
        submitBehavior="submit"
        value={address.value}
        onBlur={() => {
          setFocused(false);
          address.reset();
        }}
        onChangeText={address.type}
        onFocus={() => setFocused(true)}
        onKeyPress={({ nativeEvent }) => {
          if (nativeEvent.key === "Escape") {
            address.reset();
            leave();
          }
        }}
        onSubmitEditing={({ nativeEvent }) => {
          if (address.submit(nativeEvent.text)) {
            leave();
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { borderWidth: 1, flex: 1, height: SIZES.button, justifyContent: "center", minWidth: 0 },
  field: {
    fontSize: SIZES.field,
    height: SIZES.button - 2,
    includeFontPadding: false,
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: 7,
    paddingVertical: 0,
  },
});
