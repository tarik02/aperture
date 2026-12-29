import { type ReactNode, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { PortalContext, PortalHost, usePortalStore } from "../portal.tsx";
import { Sheet, SheetFoot, SheetScroll } from "../sheet.tsx";
import { useSurface } from "../surface.tsx";
import {
  MenuLevelContext,
  type MenuRoot,
  MenuRootContext,
  type OpenLevel,
  useMenuLevel,
} from "./level.ts";

export interface MenuSheetProps {
  readonly label: string;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly head?: ReactNode;
  readonly foot?: ReactNode;
  readonly children: ReactNode;
}

export function MenuSheet({ label, isOpen, onClose, head, foot, children }: MenuSheetProps) {
  return (
    <Sheet isTall head={head} isOpen={isOpen} label={label} onClose={onClose}>
      <SheetPages foot={foot} onClose={onClose}>
        {children}
      </SheetPages>
    </Sheet>
  );
}

function SheetPages({
  onClose,
  foot,
  children,
}: {
  readonly onClose: () => void;
  readonly foot: ReactNode;
  readonly children: ReactNode;
}) {
  const pages = usePortalStore();
  const levels = useRef<OpenLevel[]>([]);
  const root = useMemo<MenuRoot>(
    () => ({ isSheet: true, close: onClose, levels }),
    [onClose, levels],
  );
  return (
    <MenuRootContext value={root}>
      <PortalContext value={pages}>
        <View style={styles.pages}>
          <MenuPage isLast={foot === undefined} onLeave={onClose}>
            {children}
          </MenuPage>
          {foot === undefined ? null : <SheetFoot>{foot}</SheetFoot>}
        </View>
        <PortalHost portal={pages} />
      </PortalContext>
    </MenuRootContext>
  );
}

export function MenuPage({
  isLast = true,
  onLeave,
  children,
}: {
  readonly isLast?: boolean | undefined;
  readonly onLeave: () => void;
  readonly children: ReactNode;
}) {
  const level = useMenuLevel(onLeave);
  const { edges } = useSurface();
  return (
    <MenuLevelContext value={level}>
      <SheetScroll
        contentContainerStyle={[styles.items, { paddingBottom: isLast ? edges.bottom + 8 : 8 }]}
        style={styles.scrolled}
      >
        {children}
      </SheetScroll>
    </MenuLevelContext>
  );
}

const styles = StyleSheet.create({
  pages: { flex: 1 },
  scrolled: { flex: 1 },
  items: { paddingHorizontal: 8 },
});
