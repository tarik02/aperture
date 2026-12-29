import type { Placement } from "@floating-ui/core";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useFloating } from "./floating.ts";
import { Popup } from "./popup.tsx";
import { Portal } from "./portal.tsx";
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
  return anchor === undefined ? null : (
    <Portal>
      <PopoverCard {...popover} anchor={anchor} />
    </Portal>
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
  useBackButton(onClose);
  return (
    <View accessibilityViewIsModal style={StyleSheet.absoluteFill}>
      <Pressable
        accessibilityLabel="Close"
        focusable={false}
        style={StyleSheet.absoluteFill}
        onPress={onClose}
      />
      <Popup accessibilityLabel={label} floating={floating} style={styles.card}>
        {children}
      </Popup>
    </View>
  );
}

const styles = StyleSheet.create({ card: { gap: 8, padding: 10 } });
