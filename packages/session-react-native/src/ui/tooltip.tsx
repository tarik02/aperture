import { type ReactNode, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { TOUCHED } from "../platform.ts";
import { useTheme } from "../theme/theme.tsx";
import { useFloating } from "./floating.ts";
import { Portal } from "./portal.tsx";
import { type Anchor, useSurface, type ViewRef } from "./surface.tsx";
import { Text } from "./text.tsx";

export interface TooltipProps {
  readonly label: string;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly children: ReactNode;
}

export function Tooltip({ label, side = "bottom", children }: TooltipProps) {
  const surface = useSurface();
  const view = useRef<ViewRef>(null);
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);
  const hide = () => setAnchor(undefined);

  if (TOUCHED) {
    return <View>{children}</View>;
  }
  return (
    <View
      ref={view}
      collapsable={false}
      onPointerDown={hide}
      onPointerEnter={() => surface.locate(view.current, setAnchor)}
      onPointerLeave={hide}
    >
      {children}
      {anchor === undefined ? null : (
        <Portal>
          <TooltipCard anchor={anchor} label={label} side={side} />
        </Portal>
      )}
    </View>
  );
}

const ARROW = 8;

function TooltipCard({
  anchor,
  label,
  side,
}: {
  readonly anchor: Anchor;
  readonly label: string;
  readonly side: NonNullable<TooltipProps["side"]>;
}) {
  const { colors, radii } = useTheme();
  const floating = useFloating({ anchor, placement: side, gap: 6 });
  const isBelow = floating.placement.startsWith("bottom");
  const pointsUpOrDown = isBelow || floating.placement.startsWith("top");
  return (
    <View
      collapsable={false}
      pointerEvents="none"
      style={[
        styles.card,
        { backgroundColor: colors.foreground, borderRadius: radii.md },
        floating.style,
      ]}
      onLayout={floating.onLayout}
    >
      {pointsUpOrDown ? (
        <View
          style={[
            styles.arrow,
            isBelow ? { top: -ARROW / 4 } : { bottom: -ARROW / 4 },
            {
              backgroundColor: colors.foreground,
              left: anchor.x + anchor.width / 2 - floating.x - ARROW / 2,
            },
          ]}
        />
      ) : null}
      <Text size="xs" tone="background">
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { maxWidth: 320, paddingHorizontal: 12, paddingVertical: 6 },
  arrow: {
    borderRadius: 1,
    height: ARROW,
    position: "absolute",
    transform: [{ rotate: "45deg" }],
    width: ARROW,
  },
});
