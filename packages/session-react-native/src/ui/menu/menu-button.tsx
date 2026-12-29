import type { ReactNode } from "react";
import { useRef } from "react";
import { IconButton, type IconButtonProps } from "../button.tsx";
import type { ViewRef } from "../surface.tsx";
import { Menu, type MenuProps, useMenu } from "./menu.tsx";

export interface MenuButtonProps
  extends
    Omit<IconButtonProps, "children" | "onPress" | "isOpen" | "ref" | "hidesLabel">,
    Pick<MenuProps, "width" | "placement" | "head" | "foot"> {
  readonly children: ReactNode;
}

export function MenuButton({
  label,
  width,
  placement = "bottom-end",
  head,
  foot,
  children,
  ...button
}: MenuButtonProps) {
  const view = useRef<ViewRef>(null);
  const menu = useMenu();
  return (
    <>
      <IconButton
        {...button}
        ref={view}
        isOpen={menu.isOpen}
        label={label}
        onPress={() => menu.openAt(view.current)}
      />
      <Menu
        keepsSide
        anchor={menu.anchor}
        foot={foot}
        head={head}
        label={label}
        placement={placement}
        width={width}
        onClose={menu.close}
      >
        {children}
      </Menu>
    </>
  );
}
