import { type ReactNode, useEffect, useEffectEvent, useMemo, useState } from "react";
import {
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  PanResponder,
  Pressable,
  StyleSheet,
  useAnimatedValue,
  View,
} from "react-native";
import { fade } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Portal } from "./portal.tsx";
import { useSurface } from "./surface.tsx";

const MOVES_MS = 260;
const MOVES = Easing.bezier(0.32, 0.72, 0, 1);
const DRAGGED = 80;
const FLUNG = 0.5;
const TALLEST = 0.85;

export interface SheetProps {
  readonly label: string;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onClosed?: (() => void) | undefined;
  readonly head?: ReactNode;
  readonly least?: number | undefined;
  readonly children: ReactNode;
}

export function Sheet(props: SheetProps) {
  const [isThere, setThere] = useState(props.isOpen);
  if (props.isOpen && !isThere) {
    setThere(true);
  }
  if (!isThere) {
    return null;
  }
  return (
    <Portal>
      <SheetView
        {...props}
        onClosed={() => {
          setThere(false);
          props.onClosed?.();
        }}
      />
    </Portal>
  );
}

function SheetView({ label, isOpen, onClose, onClosed, head, least = 0, children }: SheetProps) {
  const { colors } = useTheme();
  const { room, edges } = useSurface();
  const [height, setHeight] = useState(room.height / 2);
  const shown = useAnimatedValue(0);
  const close = useEffectEvent(onClose);
  const closed = useEffectEvent(() => onClosed?.());

  useEffect(() => {
    if (isOpen) {
      Keyboard.dismiss();
    }
    Animated.timing(shown, {
      toValue: isOpen ? 1 : 0,
      duration: MOVES_MS,
      easing: MOVES,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !isOpen) {
        closed();
      }
    });
  }, [isOpen, shown]);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const listening = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => listening.remove();
  }, [isOpen]);

  const drag = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, { dx, dy }) => dy > 6 && dy > Math.abs(dx),
        onPanResponderMove: (_event, { dy }) => shown.setValue(1 - Math.max(dy, 0) / height),
        onPanResponderRelease: (_event, { dy, vy }) => {
          if (dy > DRAGGED || vy > FLUNG) {
            onClose();
          } else {
            Animated.spring(shown, { toValue: 1, bounciness: 0, useNativeDriver: true }).start();
          }
        },
      }),
    [shown, height, onClose],
  );

  return (
    <View
      accessibilityViewIsModal
      pointerEvents={isOpen ? "auto" : "none"}
      style={StyleSheet.absoluteFill}
    >
      <Animated.View style={[StyleSheet.absoluteFill, styles.shade, { opacity: shown }]}>
        <Pressable
          accessibilityLabel="Close"
          accessibilityRole="button"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      </Animated.View>
      <Animated.View
        accessibilityLabel={label}
        style={[
          styles.sheet,
          {
            backgroundColor: colors.popover,
            borderColor: fade(colors.foreground, 0.1),
            maxHeight: room.height * TALLEST,
            minHeight: room.height * least,
            paddingLeft: edges.left,
            paddingRight: edges.right,
            transform: [
              { translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }) },
            ],
          },
        ]}
        onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
      >
        <View {...drag.panHandlers}>
          <View style={[styles.grip, { backgroundColor: fade(colors.foreground, 0.15) }]} />
          {head}
        </View>
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  shade: { backgroundColor: "rgba(0, 0, 0, 0.4)" },
  sheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    bottom: 0,
    left: 0,
    overflow: "hidden",
    position: "absolute",
    right: 0,
  },
  grip: { alignSelf: "center", borderRadius: 2, height: 4, marginVertical: 10, width: 36 },
});
