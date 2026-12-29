import { hostOf, type Session, type Target } from "@aperture-browser/session-client";
import { use } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import { AddressField, placeOf } from "./address.tsx";
import { IconButton, Press } from "./press.tsx";
import { EdgesContext, useColors } from "./theme.ts";

export interface PhoneBarProps {
  readonly session: Session;
  readonly watched: Target | undefined;
  /** The address is typed, across the bar. */
  readonly isEditing: boolean;
  readonly onEdit: (isEditing: boolean) => void;
  readonly onTabs: () => void;
  readonly onMenu: () => void;
}

/** The bar at the foot of a phone: back, where the page is from, the tabs, and the rest. */
export function PhoneBar({ session, watched, isEditing, onEdit, onTabs, onMenu }: PhoneBarProps) {
  const colors = useColors();
  const { targets, features } = useSessionSnapshot(session);
  const changes = features.tabs.write;
  const { bottom } = use(EdgesContext);
  const bar = [
    styles.bar,
    {
      backgroundColor: colors.raised,
      borderTopColor: colors.line,
      height: HEIGHT + bottom,
      paddingBottom: bottom,
    },
  ];

  if (isEditing) {
    return (
      <View style={bar}>
        <AddressField
          autoFocus
          editable
          session={session}
          style={[styles.address, styles.typed]}
          watched={watched}
          onDone={() => onEdit(false)}
        />
        <IconButton name="Cancel" icon="close" onPress={() => onEdit(false)} />
      </View>
    );
  }

  const place = placeOf(watched);
  return (
    <View style={bar}>
      <IconButton
        name="Back"
        icon="back"
        disabled={!changes || watched?.goesBack !== true}
        onPress={() => session.go({ along: "back" })}
      />
      <Press
        name={place === "" ? "Address" : `Address: ${place}`}
        disabled={!changes || watched === undefined}
        style={[styles.address, { backgroundColor: colors.fill }]}
        onPress={() => onEdit(true)}
      >
        <Text
          numberOfLines={1}
          style={[styles.host, { color: place === "" ? colors.faint : colors.text }]}
        >
          {place === "" ? "Search or type an address" : hostOf(place)}
        </Text>
      </Press>
      <Press name={`Tabs: ${targets.length}`} style={styles.tabs} onPress={onTabs}>
        <View style={[styles.count, { borderColor: colors.text }]}>
          <Text allowFontScaling={false} style={[styles.number, { color: colors.text }]}>
            {targets.length > 99 ? ":)" : targets.length}
          </Text>
        </View>
      </Press>
      <IconButton name="Menu" icon="menu" onPress={onMenu} />
    </View>
  );
}

const HEIGHT = 56;

const styles = StyleSheet.create({
  bar: {
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 8,
  },
  address: {
    borderRadius: 20,
    flex: 1,
    height: 40,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  typed: { fontSize: 16 },
  host: { flexShrink: 1, fontSize: 15, includeFontPadding: false, textAlign: "center" },
  tabs: { borderRadius: 22, height: 44, justifyContent: "center", width: 44 },
  count: {
    alignItems: "center",
    borderRadius: 6,
    borderWidth: 1.75,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  number: {
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    includeFontPadding: false,
    lineHeight: 14,
    textAlign: "center",
  },
});
