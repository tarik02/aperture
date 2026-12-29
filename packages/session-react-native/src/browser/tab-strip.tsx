import type { Session, Target } from "@aperture-browser/session-client";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import { Icon } from "./icon.tsx";
import { IconButton, Press } from "./press.tsx";
import { TabIcon } from "./tab-icon.tsx";
import { titleOf } from "./tab-switcher.tsx";
import { SIZES, useColors } from "./theme.ts";

/** The session's tabs where there is room for a row of them, which scrolls. */
export function TabStrip({ session }: { readonly session: Session }) {
  const colors = useColors();
  const { targets, selected, features } = useSessionSnapshot(session);
  const changes = features.tabs.write;

  return (
    <View style={[styles.strip, { backgroundColor: colors.fill }]}>
      <ScrollView
        horizontal
        contentContainerStyle={styles.tabs}
        showsHorizontalScrollIndicator={false}
        style={styles.scrolled}
      >
        {targets.map((target) => (
          <Tab
            key={target.tab}
            session={session}
            target={target}
            isSelected={target.tab === selected}
            onClose={changes ? () => session.closeTab(target.tab) : undefined}
          />
        ))}
      </ScrollView>
      {changes ? (
        <IconButton name="New tab" icon="newTab" onPress={() => session.newTab()} />
      ) : null}
    </View>
  );
}

interface TabProps {
  readonly session: Session;
  readonly target: Target;
  readonly isSelected: boolean;
  /** Left out where this member closes no tabs. */
  readonly onClose: (() => void) | undefined;
}

function Tab({ session, target, isSelected, onClose }: TabProps) {
  const colors = useColors();
  const title = titleOf(target);
  const [isHovered, setHovered] = useState(false);
  const pointed = isHovered ? colors.pressed : undefined;
  return (
    // Android makes no view of one with nothing to draw, and one that has something to draw
    // later has no round corners then.
    <View
      collapsable={false}
      style={[styles.tab, { backgroundColor: isSelected ? colors.back : pointed }]}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <Press
        isPlain
        name={title}
        role="tab"
        state={{ selected: isSelected }}
        style={styles.name}
        onPress={() => session.select(target.tab)}
      >
        <TabIcon session={session} target={target} />
        <Text
          numberOfLines={1}
          style={[styles.title, { color: isSelected ? colors.text : colors.faint }]}
        >
          {title}
        </Text>
      </Press>
      {onClose === undefined ? null : (
        <Press name={`Close ${title}`} style={styles.close} onPress={onClose}>
          <Icon name="close" color={colors.faint} size={14} />
        </Press>
      )}
    </View>
  );
}

const HEIGHT = SIZES.button;

const styles = StyleSheet.create({
  strip: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
    height: HEIGHT + 8,
    paddingHorizontal: 6,
  },
  scrolled: { flexGrow: 0, flexShrink: 1 },
  tabs: { alignItems: "center", gap: 4 },
  tab: {
    alignItems: "center",
    borderRadius: 8,
    flexDirection: "row",
    height: HEIGHT,
    paddingRight: 4,
  },
  name: { borderRadius: 8, gap: 8, height: HEIGHT, paddingHorizontal: 10 },
  title: { fontSize: SIZES.small, includeFontPadding: false, maxWidth: 160, minWidth: 48 },
  close: { borderRadius: 6, height: HEIGHT - 8, justifyContent: "center", width: HEIGHT - 8 },
});
