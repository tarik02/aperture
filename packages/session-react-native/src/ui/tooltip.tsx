import { type ReactNode, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useOver } from "../over.ts";
import { TOUCHED } from "../platform.ts";
import { useTheme } from "../theme/theme.tsx";
import { useFloating } from "./floating.ts";
import { FadingView, Floats } from "./floats.tsx";
import { type Anchor, useSurface, type ViewRef } from "./surface.tsx";
import { Text } from "./text.tsx";

export interface TooltipProps {
  readonly label: string;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly isOff?: boolean | undefined;
  readonly children: ReactNode;
}

export function Tooltip({ label, side = "bottom", isOff = false, children }: TooltipProps) {
  const surface = useSurface();
  const view = useRef<ViewRef>(null);
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);
  const hide = () => setAnchor(undefined);
  const over = useOver((isOver) => setAnchor(isOver ? surface.locate(view.current) : undefined));

  if (TOUCHED) {
    return <View>{children}</View>;
  }
  return (
    <View
      ref={view}
      collapsable={false}
      onPointerDown={hide}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
    >
      {children}
      <Floats>
        {isOff || anchor === undefined ? null : (
          <TooltipCard anchor={anchor} label={label} side={side} />
        )}
      </Floats>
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
    <FadingView
      ref={floating.ref}
      isPlaced={floating.isPlaced}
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
    </FadingView>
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
