import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { TOUCHED } from "../platform.ts";
import { FadingView, useIsShown } from "./floats.tsx";
import { KeyboardContext, useKeyboardOf } from "./keyboard.ts";
import { useSurface, type ViewRef } from "./surface.tsx";
import { useBackButton } from "./use-back-button.ts";

export interface DialogProps {
  readonly label: string;
  readonly style?: StyleProp<ViewStyle>;
  /** For a desktop's keys, but for Escape; true for one that it took. */
  readonly onKey?: ((key: string) => boolean) | undefined;
  readonly onPointerMove?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** What it is in is `Floats`, which has it fade as it goes. */
export function Dialog({ label, style, onKey, onPointerMove, onClose, children }: DialogProps) {
  const { closeByEscape } = useSurface();
  const isShown = useIsShown();
  const layer = useRef<ViewRef>(null);
  const takeKeyboard = useKeyboardOf(layer, isShown);
  const close = useEffectEvent(onClose);
  useBackButton(onClose, isShown);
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
      // Before a button in it, which has the keyboard once it was pressed.
      onKeyDownCapture={(event) => {
        if (onKey?.(event.nativeEvent.key) === true) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <KeyboardContext value={takeKeyboard}>
        <FadingView isPlaced style={[StyleSheet.absoluteFill, styles.shade]}>
          <Pressable
            accessibilityLabel="Close"
            focusable={false}
            style={StyleSheet.absoluteFill}
            onPress={onClose}
          />
          <View accessibilityLabel={label} style={style} onPointerMove={onPointerMove}>
            {children}
          </View>
        </FadingView>
      </KeyboardContext>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { outlineColor: "transparent", outlineWidth: 0 },
  shade: {
    alignItems: "center",
    backgroundColor: "rgba(0, 0, 0, 0.1)",
    justifyContent: "center",
  },
});
