import type { Session, Snapshot } from "@aperture-browser/session-client";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import type { NativePlatform } from "../platform.ts";
import { type MenuItem, MenuItems } from "./menu.tsx";
import { Sheet } from "./sheet.tsx";
import { useColors } from "./theme.ts";

type Menu = NonNullable<Snapshot["menu"]>;

export const copyText = (session: Session, text: string) =>
  void session.copyHere([{ type: "text/plain", data: new TextEncoder().encode(text) }]);

/** What there is to do with what the page's menu was asked for on. */
const itemsOf = (
  session: Session,
  { features, selected }: Snapshot,
  platform: NativePlatform,
  { link, image, text, editable }: Menu,
): readonly MenuItem[] => {
  const items: MenuItem[] = [];
  const changes = features.tabs.write;
  const reads = features.clipboard.read && platform.clipboard !== undefined;
  const writes = features.clipboard.write && platform.clipboard !== undefined;

  if (link !== undefined) {
    if (changes) {
      items.push({
        name: "Open link in new tab",
        icon: "open",
        act: () => session.go({ url: link }, { newTab: true, after: selected }),
      });
    }
    if (platform.clipboard !== undefined) {
      items.push({
        name: "Copy link address",
        icon: "link",
        act: () => copyText(session, link),
      });
    }
  }
  if (image !== undefined) {
    if (changes) {
      items.push({
        name: "Open picture in new tab",
        icon: "open",
        act: () => session.go({ url: image }, { newTab: true, after: selected }),
      });
    }
    if (reads) {
      items.push({
        name: "Copy picture",
        icon: "picture",
        act: () => session.copyPicture(image),
      });
    }
  }
  if (text !== undefined && reads) {
    items.push({ name: "Copy", icon: "copy", act: () => session.copySelection() });
  }
  if (editable) {
    if (writes) {
      items.push({ name: "Paste", icon: "paste", act: () => void session.paste() });
    }
    items.push({ name: "Select all", icon: "selectAll", act: () => session.selectAll() });
  }
  if (items.length === 0 && changes) {
    items.push(
      { name: "Back", icon: "back", act: () => session.go({ along: "back" }) },
      { name: "Forward", icon: "forward", act: () => session.go({ along: "forward" }) },
      { name: "Reload", icon: "reload", act: () => session.go({ along: "reload" }) },
    );
  }
  return items;
};

export interface PageMenuProps {
  readonly session: Session;
  readonly platform: NativePlatform;
}

/** The page's menu, by a finger that rests: a sheet, near the thumb. */
export function PageSheet({ session, platform }: PageMenuProps) {
  const colors = useColors();
  const snapshot = useSessionSnapshot(session);
  const { menu } = snapshot;
  /** What it was asked for on is still told while the sheet goes. */
  const [last, setLast] = useState(menu);
  if (menu !== undefined && menu !== last) {
    setLast(menu);
  }
  const close = () => session.dismissMenu();
  const about = last?.link ?? last?.image ?? last?.text;

  return (
    <Sheet
      isOpen={menu !== undefined}
      onClose={close}
      head={
        about === undefined ? undefined : (
          <Text numberOfLines={2} style={[styles.about, { color: colors.faint }]}>
            {about}
          </Text>
        )
      }
    >
      <View style={styles.items}>
        {last === undefined ? null : (
          <MenuItems items={itemsOf(session, snapshot, platform, last)} onDone={close} />
        )}
      </View>
    </Sheet>
  );
}

/** The page's menu, by the right button: at the pointer, within the picture's stage. */
export function PagePopover({ session, platform }: PageMenuProps) {
  const colors = useColors();
  const snapshot = useSessionSnapshot(session);
  const { menu } = snapshot;
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [size, setSize] = useState({ width: 0, height: 0 });

  if (menu === undefined) {
    return null;
  }
  const within = (at: number, room: number, taken: number) =>
    Math.max(MARGIN, Math.min(at, room - taken - MARGIN));
  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent }) => setStage(nativeEvent.layout)}
    >
      <View
        accessibilityRole="menu"
        style={[
          styles.popover,
          {
            backgroundColor: colors.raised,
            borderColor: colors.line,
            left: within(menu.x, stage.width, size.width),
            top: within(menu.y, stage.height, size.height),
            // Not before it is known where there is room for it.
            opacity: stage.width > 0 && size.width > 0 ? 1 : 0,
          },
        ]}
        onLayout={({ nativeEvent }) => setSize(nativeEvent.layout)}
      >
        <MenuItems
          items={itemsOf(session, snapshot, platform, menu)}
          onDone={() => session.dismissMenu()}
        />
      </View>
    </View>
  );
}

/** What is left between the menu and the edge of the stage. */
const MARGIN = 4;

const styles = StyleSheet.create({
  about: { fontSize: 13, paddingBottom: 8, paddingHorizontal: 20 },
  items: { paddingHorizontal: 8 },
  popover: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.18)",
    minWidth: 208,
    padding: 4,
    position: "absolute",
  },
});
