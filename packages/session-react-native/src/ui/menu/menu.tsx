import type { Placement } from "@floating-ui/core";
import { createContext, type ReactNode, use, useEffect, useMemo, useRef, useState } from "react";
import { type PointerEvent, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { TOUCHED } from "../../platform.ts";
import { useFloating } from "../floating.ts";
import { Popup } from "../popup.tsx";
import { Portal } from "../portal.tsx";
import { type Anchor, useSurface, type ViewRef } from "../surface.tsx";
import { useBackButton } from "../use-back-button.ts";
import { MenuLevelContext, type MenuRoot, MenuRootContext, useMenuLevel } from "./level.ts";
import { MenuSheet } from "./menu-sheet.tsx";

export const SheetsContext = createContext(false);

export interface MenuState {
  readonly anchor: Anchor | undefined;
  readonly isOpen: boolean;
  readonly openAt: (view: ViewRef | null) => void;
  readonly openAtPointer: (event: PointerEvent) => void;
  readonly close: () => void;
}

export function useMenu(): MenuState {
  const { locate, locatePoint } = useSurface();
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);
  return useMemo(
    () => ({
      anchor,
      isOpen: anchor !== undefined,
      openAt: (view) => locate(view, setAnchor),
      openAtPointer: ({ nativeEvent: { clientX, clientY } }) =>
        locatePoint(clientX, clientY, setAnchor),
      close: () => setAnchor(undefined),
    }),
    [anchor, locate, locatePoint],
  );
}

export interface MenuProps extends Pick<MenuState, "anchor"> {
  readonly label: string;
  readonly onClose: () => void;
  readonly placement?: Placement | undefined;
  readonly gap?: number | undefined;
  readonly width?: number | undefined;
  readonly keepsSide?: boolean | undefined;
  readonly head?: ReactNode;
  readonly foot?: ReactNode;
  readonly children: ReactNode;
}

export function Menu({ anchor, head, foot, ...menu }: MenuProps) {
  if (use(SheetsContext)) {
    return (
      <MenuSheet
        foot={foot}
        head={head}
        isOpen={anchor !== undefined}
        label={menu.label}
        onClose={menu.onClose}
      >
        {menu.children}
      </MenuSheet>
    );
  }
  return anchor === undefined ? null : (
    <Portal>
      <MenuPopup {...menu} anchor={anchor} />
    </Portal>
  );
}

function MenuPopup({ onClose, children, ...popup }: MenuProps & { readonly anchor: Anchor }) {
  const { giveKeyboardBack } = useSurface();
  const layer = useRef<ViewRef>(null);
  const levels = useRef<MenuRoot["levels"]["current"]>([]);
  const root = useMemo<MenuRoot>(
    () => ({ isSheet: false, close: onClose, levels }),
    [onClose, levels],
  );

  useEffect(() => {
    if (TOUCHED) {
      return undefined;
    }
    layer.current?.focus();
    return giveKeyboardBack;
  }, [giveKeyboardBack]);

  return (
    <MenuRootContext value={root}>
      <View
        ref={layer}
        accessibilityViewIsModal
        collapsable={false}
        focusable={!TOUCHED}
        style={[StyleSheet.absoluteFill, styles.layer]}
        onKeyDown={(event) => {
          if (levels.current.at(-1)?.(event.nativeEvent.key) === true) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        <Pressable
          accessibilityLabel="Close the menu"
          focusable={false}
          style={StyleSheet.absoluteFill}
          onPointerDown={({ nativeEvent }) => {
            // The other buttons press nothing, and are for what is below the menu.
            if (nativeEvent.button > 0) {
              onClose();
            }
          }}
          onPress={onClose}
        />
        <MenuCard {...popup} onLeave={onClose}>
          {children}
        </MenuCard>
      </View>
    </MenuRootContext>
  );
}

export interface MenuCardProps extends Omit<MenuProps, "onClose" | "anchor" | "head" | "foot"> {
  readonly anchor: Anchor;
  readonly along?: number | undefined;
  readonly onLeave: () => void;
  readonly beginsAtFirst?: boolean | undefined;
  readonly onPointerEnter?: (() => void) | undefined;
}

export function MenuCard({
  label,
  anchor,
  placement = "bottom-start",
  gap,
  along,
  width,
  keepsSide,
  onLeave,
  beginsAtFirst,
  onPointerEnter,
  children,
}: MenuCardProps) {
  const level = useMenuLevel(onLeave, beginsAtFirst);
  useBackButton(onLeave);
  const floating = useFloating({ anchor, placement, gap, along, keepsSide });
  return (
    <MenuLevelContext value={level}>
      <Popup
        accessibilityLabel={label}
        accessibilityRole="menu"
        floating={floating}
        onPointerEnter={onPointerEnter}
      >
        <ScrollView
          contentContainerStyle={styles.items}
          keyboardShouldPersistTaps="handled"
          style={[
            styles.scrolled,
            { maxHeight: floating.maxHeight - EDGES, minWidth: 128, width: width && width - EDGES },
          ]}
        >
          {children}
        </ScrollView>
      </Popup>
    </MenuLevelContext>
  );
}

const EDGES = 2;

const styles = StyleSheet.create({
  // The keyboard is in it, which its rows show.
  layer: { outlineColor: "transparent", outlineWidth: 0 },
  scrolled: { flexGrow: 0 },
  items: { padding: 4 },
});
