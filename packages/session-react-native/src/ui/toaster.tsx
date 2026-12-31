import type { Notice } from "@aperture-browser/workbench-core";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { Animated, StyleSheet, useAnimatedValue, View } from "react-native";
import { useOver } from "../over.ts";
import type { Color } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Icon, type IconName } from "./icon.tsx";
import { Press } from "./press.tsx";
import { Spinner } from "./spinner.tsx";
import { SETTLES, useMove } from "./motion.tsx";
import { useSurface } from "./surface.tsx";
import { Text } from "./text.tsx";
import type { Toast, ToastStore } from "./toasts.ts";

const LASTS_MS = 4000;
const COMES_MS = 400;
const GOES_MS = 200;

interface Look {
  readonly back: Color;
  readonly border: Color;
  readonly text: Color;
}

const RICH: Readonly<Record<"done" | "failed", { readonly light: Look; readonly dark: Look }>> = {
  done: {
    light: { back: "#ecfdf3", border: "#bffcd9", text: "#008a2e" },
    dark: { back: "#001f0f", border: "#003d1c", text: "#59f3a6" },
  },
  failed: {
    light: { back: "#fff0f0", border: "#ffe0e1", text: "#e60000" },
    dark: { back: "#2d0607", border: "#4d0408", text: "#ff9ea1" },
  },
};

const ICONS: Readonly<Record<"done" | "failed", IconName>> = {
  done: "circleCheck",
  failed: "octagonX",
};

const useLook = (kind: Notice["kind"]): Look => {
  const { colors, isDark } = useTheme();
  if (kind === "done" || kind === "failed") {
    return RICH[kind][isDark ? "dark" : "light"];
  }
  return { back: colors.popover, border: colors.border, text: colors.popoverForeground };
};

const MARGIN = 16;

export interface ToasterProps {
  readonly toasts: ToastStore;
  readonly above?: number | undefined;
}

export function Toaster({ toasts, above = 0 }: ToasterProps) {
  const { room, edges, covered } = useSurface();
  const shown = useSyncExternalStore(toasts.subscribe, toasts.getSnapshot, toasts.getSnapshot);
  const width = Math.min(356, room.width - 2 * MARGIN);
  const [kept, setKept] = useState<readonly Toast[]>(shown);
  const came = shown.filter(({ id }) => kept.every((one) => one.id !== id));
  if (came.length > 0) {
    setKept([...kept, ...came]);
  }
  return kept.length === 0 ? null : (
    <View
      pointerEvents="box-none"
      style={[styles.stack, { bottom: Math.max(MARGIN, Math.max(edges.bottom, covered) + above) }]}
    >
      {kept.map((last) => {
        const toast = shown.find(({ id }) => id === last.id);
        return (
          <ToastCard
            key={last.id}
            isShown={toast !== undefined}
            toast={toast ?? last}
            width={width}
            onDismiss={() => toasts.dismiss(last.id)}
            onGone={() => setKept((before) => before.filter(({ id }) => id !== last.id))}
          />
        );
      })}
    </View>
  );
}

function ToastCard({
  toast,
  isShown,
  width,
  onDismiss,
  onGone,
}: {
  readonly toast: Toast;
  readonly isShown: boolean;
  readonly width: number;
  readonly onDismiss: () => void;
  readonly onGone: () => void;
}) {
  const { kind, message, description, action, lasts = LASTS_MS, onClose } = toast;
  const { colors, radii } = useTheme();
  const look = useLook(kind);
  const [isHovered, setHovered] = useState(false);
  const over = useOver(setHovered);
  const shown = useAnimatedValue(0);
  const dismiss = useEffectEvent(onDismiss);

  const move = useMove();
  const gone = useEffectEvent(onGone);
  useEffect(
    () =>
      move(shown, isShown ? 1 : 0, {
        duration: isShown ? COMES_MS : GOES_MS,
        easing: SETTLES,
        onDone: () => {
          if (!isShown) {
            gone();
          }
        },
      }),
    [isShown, move, shown],
  );

  const isStaying = isHovered || kind === "underway" || lasts === Number.POSITIVE_INFINITY;
  useEffect(() => {
    if (isStaying) {
      return undefined;
    }
    const timer = setTimeout(() => dismiss(), lasts);
    return () => clearTimeout(timer);
  }, [toast, isStaying, lasts]);

  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      pointerEvents={isShown ? "auto" : "none"}
      style={[
        styles.toast,
        {
          backgroundColor: look.back,
          borderColor: look.border,
          borderRadius: radii.lg,
          opacity: shown,
          transform: [
            { translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) },
          ],
          width,
        },
      ]}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
    >
      <View style={styles.said}>
        {kind === "underway" ? <Spinner color={look.text} /> : null}
        {kind === "done" || kind === "failed" ? (
          <Icon name={ICONS[kind]} color={look.text} />
        ) : null}
        <View style={styles.words}>
          <Text color={look.text} style={styles.text} weight="500">
            {message}
          </Text>
          {description === undefined ? null : (
            <Text color={look.text} style={styles.text}>
              {description}
            </Text>
          )}
        </View>
      </View>
      {action === undefined ? null : (
        <Press
          label={action.label}
          slop={8}
          style={() => [
            styles.action,
            { backgroundColor: colors.popoverForeground, borderRadius: radii.sm },
          ]}
          onPress={() => {
            action.act();
            onDismiss();
          }}
        >
          <Text size="xs" tone="popover" weight="500">
            {action.label}
          </Text>
        </Press>
      )}
      {kind === "underway" ? null : (
        <Press
          label="Close"
          slop={12}
          style={({ isHovered: isOver }) => [
            styles.close,
            { backgroundColor: isOver ? colors.muted : look.back, borderColor: look.border },
          ]}
          onPress={() => {
            onClose?.();
            onDismiss();
          }}
        >
          <Icon name="close" color={look.text} size={12} />
        </Press>
      )}
    </Animated.View>
  );
}

const CLOSE = 20;

const styles = StyleSheet.create({
  // No wider than what is in it: beside it the wheel is the page's.
  stack: { alignSelf: "center", gap: 14, position: "absolute" },
  toast: {
    alignItems: "center",
    borderWidth: 1,
    boxShadow: "0 4px 12px rgba(0, 0, 0, 0.1)",
    flexDirection: "row",
    gap: 6,
    padding: 16,
  },
  said: { alignItems: "center", flex: 1, flexDirection: "row", gap: 10 },
  words: { flex: 1, gap: 2 },
  text: { fontSize: 13, lineHeight: 19 },
  action: { height: 24, justifyContent: "center", paddingHorizontal: 8 },
  close: {
    borderRadius: CLOSE / 2,
    borderWidth: 1,
    height: CLOSE,
    justifyContent: "center",
    left: -CLOSE * 0.35,
    position: "absolute",
    top: -CLOSE * 0.35,
    width: CLOSE,
  },
});
