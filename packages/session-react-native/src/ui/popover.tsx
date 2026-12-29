import type { Placement } from "@floating-ui/core";
import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { TOUCHED } from "../platform.ts";
import { useFloating } from "./floating.ts";
import { Floats, useIsShown } from "./floats.tsx";
import { KeyboardContext, useKeyboardOf } from "./keyboard.ts";
import { Popup } from "./popup.tsx";
import { type Anchor, useSurface, type ViewRef } from "./surface.tsx";
import { useBackButton } from "./use-back-button.ts";

export interface PopoverProps {
  readonly label: string;
  readonly anchor: Anchor | undefined;
  readonly placement?: Placement | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function Popover({ anchor, ...popover }: PopoverProps) {
  return (
    <Floats>{anchor === undefined ? null : <PopoverCard {...popover} anchor={anchor} />}</Floats>
  );
}

function PopoverCard({
  label,
  anchor,
  placement = "bottom",
  style,
  onClose,
  children,
}: PopoverProps & { readonly anchor: Anchor }) {
  const floating = useFloating({ anchor, placement });
  const isShown = useIsShown();
  useBackButton(onClose, isShown);
  const layer = useRef<ViewRef>(null);
  const takeKeyboard = useKeyboardOf(layer, isShown);
  const { closeByEscape } = useSurface();
  const close = useEffectEvent(onClose);
  useEffect(() => (isShown ? closeByEscape(() => close()) : undefined), [closeByEscape, isShown]);
  return (
    <View
      ref={layer}
      // Until it is gone: react-native-gpui gives the keyboard back to this layer otherwise.
      accessibilityViewIsModal
      collapsable={false}
      focusable={!TOUCHED && isShown}
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, styles.layer]}
    >
      {isShown ? (
        <Pressable
          accessibilityLabel="Close"
          focusable={false}
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      ) : null}
      <Popup accessibilityLabel={label} floating={floating} style={[styles.card, style]}>
        <KeyboardContext value={takeKeyboard}>{children}</KeyboardContext>
      </Popup>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { outlineColor: "transparent", outlineWidth: 0 },
  card: { gap: 8, padding: 10 },
});
