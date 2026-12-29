import { type ReactNode, use, useEffect, useEffectEvent, useMemo, useState } from "react";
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
import { EdgesContext, useColors } from "./theme.ts";

const MOVES_MS = 220;
/** How far a finger drags the sheet down, or how fast, for it to go. */
const DRAGGED = 80;
const FLUNG = 0.5;

export interface SheetProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  /** What stands at its head, by which it is dragged down as well. */
  readonly head?: ReactNode;
  readonly children: ReactNode;
}

/**
 * A sheet over the foot of the browser, and not of the screen: an app may have the browser
 * in a part of it. It goes by a press beside it, dragged down, and by Android's Back.
 */
export function Sheet({ isOpen, onClose, head, children }: SheetProps) {
  const colors = useColors();
  const edges = use(EdgesContext);
  /** It is there for a while after it was closed, on its way out. */
  const [isThere, setThere] = useState(isOpen);
  if (isOpen && !isThere) {
    setThere(true);
  }
  const [height, setHeight] = useState(480);
  /** From 0, out of sight, to 1. */
  const shown = useAnimatedValue(0);
  const close = useEffectEvent(onClose);

  useEffect(() => {
    if (isOpen) {
      Keyboard.dismiss();
    }
    Animated.timing(shown, {
      toValue: isOpen ? 1 : 0,
      duration: MOVES_MS,
      easing: Easing.bezier(0.2, 0.8, 0.2, 1),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !isOpen) {
        setThere(false);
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

  if (!isThere) {
    return null;
  }
  return (
    <View
      accessibilityViewIsModal
      pointerEvents={isOpen ? "auto" : "none"}
      style={StyleSheet.absoluteFill}
    >
      <Animated.View
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.shade, opacity: shown }]}
      >
        <Pressable
          accessibilityLabel="Close"
          accessibilityRole="button"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      </Animated.View>
      <Animated.View
        style={[
          styles.sheet,
          {
            backgroundColor: colors.raised,
            paddingBottom: edges.bottom + 8,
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
          <View style={[styles.grip, { backgroundColor: colors.pressed }]} />
          {head}
        </View>
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    bottom: 0,
    left: 0,
    maxHeight: "85%",
    position: "absolute",
    right: 0,
  },
  grip: { alignSelf: "center", borderRadius: 2, height: 4, marginVertical: 8, width: 36 },
});
