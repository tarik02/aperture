import type { Placement } from "@floating-ui/core";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useFloating } from "./floating.ts";
import { Floats, useIsShown } from "./floats.tsx";
import { Popup } from "./popup.tsx";
import type { Anchor } from "./surface.tsx";
import { useBackButton } from "./use-back-button.ts";

export interface PopoverProps {
  readonly label: string;
  readonly anchor: Anchor | undefined;
  readonly placement?: Placement | undefined;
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
  onClose,
  children,
}: PopoverProps & { readonly anchor: Anchor }) {
  const floating = useFloating({ anchor, placement });
  const isShown = useIsShown();
  useBackButton(onClose, isShown);
  return (
    <View
      accessibilityViewIsModal={isShown}
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
    >
      {isShown ? (
        <Pressable
          accessibilityLabel="Close"
          focusable={false}
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      ) : null}
      <Popup accessibilityLabel={label} floating={floating} style={styles.card}>
        {children}
      </Popup>
    </View>
  );
}

const styles = StyleSheet.create({ card: { gap: 8, padding: 10 } });
