import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Keyboard,
  Pressable,
  ScrollView,
  type ScrollViewProps,
  StyleSheet,
  View,
} from "react-native";
import { fade } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Portal } from "./portal.tsx";
import { useSheetDrag } from "./sheet-drag.ts";
import { useThumbSide } from "./side.ts";
import { useSurface, type ViewRef } from "./surface.tsx";
import { useBackButton } from "./use-back-button.ts";

const TOP_GAP = 24;
const ASIDE_WIDTH = 368;
const ASIDE_GAP = 56;
const HIGHEST_OF_ITS_OWN = 0.6;

interface SheetState {
  readonly scrolls: boolean;
  /** Set while what is in it is dragged, and the sheet is not. */
  readonly isHeld: RefObject<boolean>;
  readonly seen: Animated.Value;
  readonly stops: readonly number[];
}

const SheetContext = createContext<SheetState | null>(null);

export function useSheet(): SheetState {
  const sheet = use(SheetContext);
  if (sheet === null) {
    throw new Error("A sheet's parts are used outside a Sheet");
  }
  return sheet;
}

export function SheetScroll(props: ScrollViewProps) {
  const { scrolls } = useSheet();
  return <ScrollView keyboardShouldPersistTaps="handled" {...props} scrollEnabled={scrolls} />;
}

/** Keeps what is below a sheet's body at the foot of what is seen of the sheet. */
export function SheetFoot({ children }: { readonly children: ReactNode }) {
  const { seen, stops } = useSheet();
  const [least = 0, most = least] = stops;
  return (
    <Animated.View
      style={{
        transform: [
          {
            translateY:
              most > least
                ? seen.interpolate({
                    inputRange: [least, most],
                    outputRange: [least - most, 0],
                    extrapolate: "clamp",
                  })
                : 0,
          },
        ],
      }}
    >
      {children}
    </Animated.View>
  );
}

export interface SheetProps {
  readonly label: string;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onClosed?: (() => void) | undefined;
  readonly head?: ReactNode;
  /** It opens half of the way up, and is dragged up for the rest. */
  readonly isTall?: boolean | undefined;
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

function SheetView({
  label,
  isOpen,
  onClose,
  onClosed,
  head,
  isTall = false,
  children,
}: SheetProps) {
  const { colors } = useTheme();
  const { room, edges, covered } = useSurface();
  const side = useThumbSide();
  const isAside = side !== "bottom";
  const view = useRef<ViewRef>(null);
  const [height, setHeight] = useState(0);
  const space = room.height - covered;
  const highest = space - edges.top - TOP_GAP;
  const size = isAside
    ? Math.min(ASIDE_WIDTH + edges[side], room.width - ASIDE_GAP)
    : isTall
      ? highest
      : height;
  const least = !isAside && isTall ? space / 2 : size;
  const stops = useMemo(() => (least < size ? [least, size] : [size]), [least, size]);
  const {
    seen,
    head: byHead,
    body,
    scrolls,
    isHeld,
  } = useSheetDrag({
    side,
    stops,
    isOpen,
    onClose,
    onClosed: () => onClosed?.(),
  });
  const sheet = useMemo(() => ({ scrolls, isHeld, seen, stops }), [scrolls, isHeld, seen, stops]);

  useEffect(() => {
    if (isOpen) {
      Keyboard.dismiss();
    }
  }, [isOpen]);
  useBackButton(onClose, isOpen);
  const measure = () => setHeight(view.current?.getBoundingClientRect().height ?? 0);
  useLayoutEffect(measure, []);

  const hidden = seen.interpolate({
    inputRange: [0, Math.max(size, 1)],
    outputRange: [side === "left" ? -size : size, 0],
  });
  return (
    <View
      accessibilityViewIsModal
      pointerEvents={isOpen ? "auto" : "none"}
      style={[StyleSheet.absoluteFill, { bottom: covered }]}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          styles.shade,
          {
            opacity: seen.interpolate(
              least < size
                ? { inputRange: [0, least, size], outputRange: [0, 0.12, 0.32] }
                : { inputRange: [0, Math.max(size, 1)], outputRange: [0, 0.32] },
            ),
          },
        ]}
      >
        <Pressable
          accessibilityLabel="Close"
          accessibilityRole="button"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      </Animated.View>
      <Animated.View
        ref={view}
        accessibilityLabel={label}
        style={[
          styles.sheet,
          {
            backgroundColor: colors.popover,
            boxShadow: `0 0 0 1px ${fade(colors.foreground, 0.1)}, 0 0 24px rgba(0, 0, 0, 0.12)`,
          },
          isAside
            ? {
                bottom: 0,
                paddingLeft: side === "left" ? edges.left : 0,
                paddingRight: side === "right" ? edges.right : 0,
                paddingTop: edges.top,
                top: 0,
                transform: [{ translateX: hidden }],
                width: size,
                ...(side === "left" ? styles.left : styles.right),
              }
            : {
                height: isTall ? highest : undefined,
                maxHeight: isTall ? undefined : space * HIGHEST_OF_ITS_OWN,
                paddingLeft: edges.left,
                paddingRight: edges.right,
                transform: [{ translateY: hidden }],
                ...styles.foot,
              },
        ]}
        onLayout={measure}
        {...body}
      >
        <View {...byHead}>
          {isAside ? (
            <View style={styles.headRoom} />
          ) : (
            <View style={[styles.grip, { backgroundColor: fade(colors.foreground, 0.2) }]} />
          )}
          {head}
        </View>
        <SheetContext value={sheet}>{children}</SheetContext>
        {isAside ? (
          <View
            pointerEvents="none"
            style={[
              styles.sideGrip,
              side === "left" ? { right: 6 } : { left: 6 },
              { backgroundColor: fade(colors.foreground, 0.2), top: space / 2 - 18 },
            ]}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}

const ROUND = 16;

const styles = StyleSheet.create({
  shade: { backgroundColor: "#000000" },
  sheet: { overflow: "hidden", position: "absolute" },
  foot: {
    borderTopLeftRadius: ROUND,
    borderTopRightRadius: ROUND,
    bottom: 0,
    left: 0,
    right: 0,
  },
  left: { borderBottomRightRadius: ROUND, borderTopRightRadius: ROUND, left: 0 },
  right: { borderBottomLeftRadius: ROUND, borderTopLeftRadius: ROUND, right: 0 },
  headRoom: { height: 8 },
  grip: { alignSelf: "center", borderRadius: 2, height: 4, marginVertical: 8, width: 36 },
  sideGrip: { borderRadius: 2, height: 36, position: "absolute", width: 4 },
});
