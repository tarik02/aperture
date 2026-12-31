import { hostOf, type Session, type Target } from "@aperture-browser/session-client";
import { useState } from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import { placeOf } from "./address.tsx";
import { IconButton, Press, TextButton } from "./press.tsx";
import { Sheet } from "./sheet.tsx";
import { TabIcon } from "./tab-icon.tsx";
import { useColors } from "./theme.ts";

/** What a tab is called: a page may have no title. */
export const titleOf = (target: Target) => {
  const title = target.title.trim();
  if (title !== "") {
    return title;
  }
  const place = placeOf(target);
  return place === "" ? "New tab" : hostOf(place);
};

export interface TabSwitcherProps {
  readonly session: Session;
  readonly isOpen: boolean;
  readonly onClose: () => void;
}

/** The session's tabs as cards, each with a small picture of its page. */
export function TabSwitcher({ session, isOpen, onClose }: TabSwitcherProps) {
  const colors = useColors();
  const { targets, selected, features } = useSessionSnapshot(session);
  const changes = features.tabs.write;

  return (
    <Sheet
      isOpen={isOpen}
      onClose={onClose}
      head={
        <View style={styles.head}>
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
            {targets.length === 1 ? "1 tab" : `${targets.length} tabs`}
          </Text>
          <TextButton
            name="New tab"
            icon="newTab"
            disabled={!changes}
            onPress={() => {
              session.newTab();
              onClose();
            }}
          />
        </View>
      }
    >
      <ScrollView contentContainerStyle={styles.cards} style={styles.scrolled}>
        {targets.map((target) => (
          <TabCard
            key={target.tab}
            session={session}
            target={target}
            isSelected={target.tab === selected}
            onSelect={() => {
              session.select(target.tab);
              onClose();
            }}
            onClose={changes ? () => session.closeTab(target.tab) : undefined}
          />
        ))}
      </ScrollView>
    </Sheet>
  );
}

interface TabCardProps {
  readonly session: Session;
  readonly target: Target;
  readonly isSelected: boolean;
  readonly onSelect: () => void;
  /** Left out where this member closes no tabs. */
  readonly onClose: (() => void) | undefined;
}

function TabCard({ session, target, isSelected, onSelect, onClose }: TabCardProps) {
  const colors = useColors();
  const title = titleOf(target);
  /** A picture of now, each time the cards are shown: the last one is of long ago. */
  const [now] = useState(Date.now);
  const shape = target.height > 0 ? target.width / target.height : CARD_SHAPE;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.back, borderColor: isSelected ? colors.strong : colors.line },
      ]}
    >
      <View style={styles.name}>
        <TabIcon session={session} target={target} />
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {title}
        </Text>
        {onClose === undefined ? null : (
          <View style={styles.close}>
            <IconButton isFaint name={`Close ${title}`} icon="close" onPress={onClose} />
          </View>
        )}
      </View>
      <Press
        name={`Switch to ${title}`}
        role="tab"
        state={{ selected: isSelected }}
        style={[styles.picture, { backgroundColor: colors.fill }]}
        onPress={onSelect}
      >
        <Image
          accessible={false}
          fadeDuration={0}
          source={{ uri: `${session.previewUrl(target.tab)}&shown=${now}` }}
          // The head of the page, as wide as the card, and wider where the page is low.
          style={
            shape > CARD_SHAPE
              ? { aspectRatio: shape, height: "100%" }
              : { aspectRatio: shape, width: "100%" }
          }
        />
      </Press>
    </View>
  );
}

const CARD_SHAPE = 4 / 3;

const styles = StyleSheet.create({
  head: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingBottom: 12,
    paddingLeft: 16,
    paddingRight: 12,
  },
  heading: { fontSize: 17, fontWeight: "600", includeFontPadding: false },
  scrolled: { flexGrow: 0 },
  cards: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    paddingBottom: 8,
    paddingHorizontal: 12,
  },
  // Two abreast, with the gap between them.
  card: {
    borderRadius: 12,
    borderWidth: 2,
    flexBasis: "45%",
    flexGrow: 1,
    maxWidth: "48.4%",
    overflow: "hidden",
  },
  name: { alignItems: "center", flexDirection: "row", gap: 8, height: 40, paddingLeft: 10 },
  title: { flex: 1, fontSize: 13, fontWeight: "500", includeFontPadding: false },
  // The button is larger than what there is of the card's head, which it may stand out of.
  close: { marginRight: -4 },
  picture: { alignItems: "flex-start", aspectRatio: CARD_SHAPE, overflow: "hidden" },
});
