import { type ReactNode, useCallback, useEffect, useEffectEvent, useMemo, useRef } from "react";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { TOUCHED } from "../platform.ts";
import { FadingView, useIsShown } from "./floats.tsx";
import { PortalContext, PortalHost, usePortalStore } from "./portal.tsx";
import { PressedContext } from "./pressed.ts";
import { type Surface, SurfaceContext, useSurface, type ViewRef } from "./surface.tsx";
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
  const surface = useSurface();
  const { giveKeyboardBack, closeByEscape } = surface;
  const isShown = useIsShown();
  const layer = useRef<ViewRef>(null);
  const portal = usePortalStore();
  const takeKeyboard = useCallback(() => layer.current?.focus(), []);
  const close = useEffectEvent(onClose);
  useBackButton(onClose, isShown);
  useEffect(() => (isShown ? closeByEscape(() => close()) : undefined), [closeByEscape, isShown]);
  useEffect(() => {
    if (TOUCHED || !isShown) {
      return undefined;
    }
    takeKeyboard();
    return giveKeyboardBack;
  }, [takeKeyboard, giveKeyboardBack, isShown]);
  const inside = useMemo<Surface>(
    () => ({ ...surface, giveKeyboardBack: takeKeyboard }),
    [surface, takeKeyboard],
  );

  return (
    <View
      ref={layer}
      accessibilityViewIsModal={isShown}
      collapsable={false}
      focusable={!TOUCHED && isShown}
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, styles.layer]}
      onKeyDown={(event) => {
        if (onKey?.(event.nativeEvent.key) === true) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <SurfaceContext value={inside}>
        <PortalContext value={portal}>
          <PressedContext value={TOUCHED ? undefined : takeKeyboard}>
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
          </PressedContext>
          <PortalHost portal={portal} />
        </PortalContext>
      </SurfaceContext>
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
