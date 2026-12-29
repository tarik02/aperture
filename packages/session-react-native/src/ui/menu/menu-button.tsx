import type { ReactNode } from "react";
import { useEffect, useEffectEvent, useRef } from "react";
import type { PointerEvent, ViewProps } from "react-native";
import { TOUCHED } from "../../platform.ts";
import { IconButton, type IconButtonProps } from "../button.tsx";
import type { ViewRef } from "../surface.tsx";
import type { OpenLevel } from "./level.ts";
import { Menu, type MenuProps, useMenu } from "./menu.tsx";

export interface MenuButtonProps
  extends
    Omit<IconButtonProps, "children" | "onPress" | "isOpen" | "pointer" | "ref" | "hidesLabel">,
    Pick<MenuProps, "width" | "placement" | "head" | "foot"> {
  readonly onOpenChange?: ((isOpen: boolean) => void) | undefined;
  readonly children: ReactNode;
}

export function MenuButton({
  label,
  width,
  placement = "bottom-end",
  head,
  foot,
  onOpenChange,
  children,
  ...button
}: MenuButtonProps) {
  const view = useRef<ViewRef>(null);
  const menu = useMenu();
  const levels = useRef<OpenLevel[]>([]);
  const told = useEffectEvent((isOpen: boolean) => onOpenChange?.(isOpen));
  useEffect(() => told(menu.isOpen), [menu.isOpen]);
  const isHeld = useRef(false);
  const tell = (what: "dragOver" | "dropOn", { nativeEvent }: PointerEvent) => {
    const at = { x: nativeEvent.clientX, y: nativeEvent.clientY };
    [...levels.current].reverse().find((level) => level[what](at));
  };
  // A mouse opens it as its button goes down, and may be let go on what is to be chosen.
  const byMouse: ViewProps = {
    onPointerDown: ({ nativeEvent }) => {
      if (nativeEvent.button === 0) {
        isHeld.current = true;
        menu.openAt(view.current);
      }
    },
    onPointerMove: (event) => {
      if (isHeld.current) {
        tell("dragOver", event);
      }
    },
    onPointerUp: (event) => {
      if (isHeld.current) {
        isHeld.current = false;
        tell("dropOn", event);
      }
    },
  };
  return (
    <>
      <IconButton
        {...button}
        ref={view}
        isOpen={menu.isOpen}
        label={label}
        pointer={TOUCHED ? undefined : byMouse}
        onPress={() => menu.openAt(view.current)}
      />
      <Menu
        keepsSide
        anchor={menu.anchor}
        foot={foot}
        head={head}
        label={label}
        levels={levels}
        placement={placement}
        width={width}
        onClose={menu.close}
      >
        {children}
      </Menu>
    </>
  );
}
