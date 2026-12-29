import type { ReactNode } from "react";
import { useRef } from "react";
import { type PointerEvent, Platform, type StyleProp, View, type ViewStyle } from "react-native";
import type { ViewRef } from "../surface.tsx";
import { Menu, useMenu } from "./menu.tsx";

export const asksForMenu = ({ nativeEvent: { button, ctrlKey } }: PointerEvent) =>
  button === 2 || (Platform.OS === "macos" && button === 0 && ctrlKey);

export interface ContextMenuProps {
  readonly label: string;
  readonly items: ReactNode;
  readonly width?: number | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}

export function ContextMenu({ label, items, width, style, children }: ContextMenuProps) {
  const view = useRef<ViewRef>(null);
  const menu = useMenu();
  return (
    <View
      ref={view}
      collapsable={false}
      style={style}
      onPointerDown={(event) => {
        if (asksForMenu(event)) {
          menu.openAtPointer(event);
        }
      }}
    >
      {children}
      <Menu
        anchor={menu.anchor}
        gap={0}
        label={label}
        placement="right-start"
        width={width}
        onClose={menu.close}
      >
        {items}
      </Menu>
    </View>
  );
}
