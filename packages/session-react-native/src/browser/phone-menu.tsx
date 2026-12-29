import type { Session, Target } from "@aperture-browser/session-client";
import { StyleSheet, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import type { NativePlatform } from "../platform.ts";
import { placeOf } from "./address.tsx";
import { type MenuItem, MenuItems, QuickItems } from "./menu.tsx";
import { copyText } from "./page-menu.tsx";
import { Sheet } from "./sheet.tsx";

export interface PhoneMenuProps {
  readonly session: Session;
  readonly platform: NativePlatform;
  readonly watched: Target | undefined;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  /** Brings up the phone's keyboard for the page. */
  readonly onType: () => void;
}

/** What there is no room for in a phone's bar, with what is done most nearest the thumb. */
export function PhoneMenu({ session, platform, watched, isOpen, onClose, onType }: PhoneMenuProps) {
  const { features, muted } = useSessionSnapshot(session);
  const changes = features.tabs.write && watched !== undefined;
  const place = placeOf(watched);

  const items: MenuItem[] = [];
  if (features.input.write) {
    items.push({ name: "Type into the page", icon: "keyboard", act: onType });
    if (features.clipboard.write && platform.clipboard !== undefined) {
      items.push({ name: "Paste", icon: "paste", act: () => void session.paste() });
    }
  }
  if (watched !== undefined && features.sound.read) {
    const isMuted = muted.includes(watched.tab);
    items.push({
      name: "Mute tab",
      icon: isMuted ? "muted" : "sound",
      isOn: isMuted,
      act: () => session.setMuted(watched.tab, !isMuted),
    });
  }
  if (changes) {
    const isDesktop = !watched.mobile;
    items.push({
      name: "Desktop site",
      icon: "desktop",
      isOn: isDesktop,
      act: () => session.setMode(isDesktop ? "mobile" : "desktop"),
    });
  }

  const quick: MenuItem[] = [
    {
      name: "Forward",
      icon: "forward",
      disabled: !changes || !watched.goesForward,
      act: () => session.go({ along: "forward" }),
    },
    {
      name: "Reload",
      icon: "reload",
      disabled: !changes,
      act: () => session.go({ along: "reload" }),
    },
    {
      name: "Copy link",
      icon: "link",
      disabled: place === "" || platform.clipboard === undefined,
      act: () => copyText(session, place),
    },
    {
      name: "New tab",
      icon: "newTab",
      disabled: !features.tabs.write,
      act: () => session.newTab(),
    },
  ];

  return (
    <Sheet isOpen={isOpen} onClose={onClose}>
      <View style={styles.items}>
        <MenuItems items={items} onDone={onClose} />
      </View>
      <QuickItems items={quick} onDone={onClose} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  items: { paddingBottom: 8, paddingHorizontal: 8 },
});
