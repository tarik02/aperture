import type { Placement } from "@floating-ui/core";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type PointerEvent, Pressable, StyleSheet, View } from "react-native";
import { TOUCHED } from "../../platform.ts";
import { useFloating } from "../floating.ts";
import { Floats, useIsShown } from "../floats.tsx";
import { KeyboardContext, useKeyboardOf } from "../keyboard.ts";
import { Popup } from "../popup.tsx";
import { Scroll } from "../scroll.tsx";
import { type Anchor, useSurface, type ViewRef } from "../surface.tsx";
import { useBackButton } from "../use-back-button.ts";
import {
  MenuLevelContext,
  type MenuRoot,
  MenuRootContext,
  type OpenLevel,
  useMenuLevel,
} from "./level.ts";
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
      openAt: (view) => setAnchor(locate(view)),
      openAtPointer: ({ nativeEvent: { clientX, clientY } }) =>
        setAnchor(locatePoint(clientX, clientY)),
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
  readonly levels?: RefObject<OpenLevel[]> | undefined;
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
  return <Floats>{anchor === undefined ? null : <MenuPopup {...menu} anchor={anchor} />}</Floats>;
}

function MenuPopup({
  levels: given,
  onClose,
  children,
  ...popup
}: MenuProps & { readonly anchor: Anchor }) {
  const layer = useRef<ViewRef>(null);
  const isShown = useIsShown();
  const own = useRef<OpenLevel[]>([]);
  const levels = given ?? own;
  const root = useMemo<MenuRoot>(
    () => ({ isSheet: false, close: onClose, levels }),
    [onClose, levels],
  );

  const takeKeyboard = useKeyboardOf(layer, isShown);
  const { closeByEscape } = useSurface();
  useEffect(
    () => (isShown ? closeByEscape(() => levels.current.at(-1)?.takeKey("Escape")) : undefined),
    [closeByEscape, isShown, levels],
  );

  return (
    <MenuRootContext value={root}>
      <View
        ref={layer}
        // Until it is gone: react-native-gpui gives the keyboard back to this layer otherwise.
        accessibilityViewIsModal
        collapsable={false}
        focusable={!TOUCHED && isShown}
        pointerEvents="box-none"
        style={[StyleSheet.absoluteFill, styles.layer]}
        onKeyDown={(event) => {
          if (levels.current.at(-1)?.takeKey(event.nativeEvent.key) === true) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {isShown ? (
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
        ) : null}
        <KeyboardContext value={takeKeyboard}>
          <MenuCard {...popup} onLeave={onClose}>
            {children}
          </MenuCard>
        </KeyboardContext>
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
  useBackButton(onLeave, useIsShown());
  const floating = useFloating({ anchor, placement, gap, along, keepsSide });
  return (
    <MenuLevelContext value={level}>
      <Popup
        accessibilityLabel={label}
        accessibilityRole="menu"
        floating={floating}
        onPointerEnter={onPointerEnter}
      >
        <Scroll
          contentContainerStyle={styles.items}
          keyboardShouldPersistTaps="handled"
          style={[
            styles.scrolled,
            { maxHeight: floating.maxHeight - EDGES, minWidth: 128, width: width && width - EDGES },
          ]}
        >
          {children}
        </Scroll>
      </Popup>
    </MenuLevelContext>
  );
}

const EDGES = 2;

const styles = StyleSheet.create({
  layer: { outlineColor: "transparent", outlineWidth: 0 },
  scrolled: { flexGrow: 0 },
  items: { padding: 4 },
});
