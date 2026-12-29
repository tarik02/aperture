import { type ReactNode, useMemo, useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { PortalContext, PortalHost, usePortalStore } from "../portal.tsx";
import { Sheet } from "../sheet.tsx";
import { useSurface } from "../surface.tsx";
import {
  MenuLevelContext,
  type MenuRoot,
  MenuRootContext,
  type OpenLevel,
  useMenuLevel,
} from "./level.ts";

const LEAST = 0.45;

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
    <Sheet head={head} isOpen={isOpen} label={label} least={LEAST} onClose={onClose}>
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
          <MenuPage onLeave={onClose}>{children}</MenuPage>
          {foot}
        </View>
        <PortalHost portal={pages} />
      </PortalContext>
    </MenuRootContext>
  );
}

export function MenuPage({
  onLeave,
  children,
}: {
  readonly onLeave: () => void;
  readonly children: ReactNode;
}) {
  const level = useMenuLevel(onLeave);
  const { edges } = useSurface();
  return (
    <MenuLevelContext value={level}>
      <ScrollView
        contentContainerStyle={[styles.items, { paddingBottom: edges.bottom + 8 }]}
        keyboardShouldPersistTaps="handled"
        style={styles.scrolled}
      >
        {children}
      </ScrollView>
    </MenuLevelContext>
  );
}

const styles = StyleSheet.create({
  pages: { flexShrink: 1 },
  scrolled: { flexGrow: 0, flexShrink: 1 },
  items: { paddingHorizontal: 8 },
});
