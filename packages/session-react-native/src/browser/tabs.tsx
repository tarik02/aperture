import type { Session, Target } from "@aperture-browser/session-client";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import { Press, useColors } from "./parts.tsx";

/** The session's tabs, in a row that scrolls. */
export function Tabs({ session }: { readonly session: Session }) {
  const colors = useColors();
  const { targets, selected, features } = useSessionSnapshot(session);
  const changes = features.tabs.write;

  return (
    <View style={[styles.row, { backgroundColor: colors.bar }]}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs}>
        {targets.map((target) => (
          <Tab
            key={target.tab}
            target={target}
            isSelected={target.tab === selected}
            onSelect={() => session.select(target.tab)}
            onClose={changes ? () => session.closeTab(target.tab) : undefined}
          />
        ))}
      </ScrollView>
      {changes ? <Press name="New tab" sign="+" onPress={() => session.newTab()} /> : null}
    </View>
  );
}

interface TabProps {
  readonly target: Target;
  readonly isSelected: boolean;
  readonly onSelect: () => void;
  /** Left out where this member closes no tabs. */
  readonly onClose: (() => void) | undefined;
}

function Tab({ target, isSelected, onSelect, onClose }: TabProps) {
  const colors = useColors();
  return (
    <View style={[styles.tab, isSelected ? { backgroundColor: colors.back } : undefined]}>
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: isSelected }}
        onPress={onSelect}
      >
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {target.title === "" ? "New tab" : target.title}
        </Text>
      </Pressable>
      {onClose === undefined ? null : <Press name="Close tab" sign="×" onPress={onClose} />}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "center", flexDirection: "row", gap: 4, minHeight: 40, paddingHorizontal: 6 },
  tabs: { flexGrow: 0, flexShrink: 1 },
  tab: { alignItems: "center", borderRadius: 8, flexDirection: "row", paddingLeft: 10 },
  title: { maxWidth: 160, paddingVertical: 8 },
});
