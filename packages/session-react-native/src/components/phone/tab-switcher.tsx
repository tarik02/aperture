import { hostOf, type Target } from "@aperture-browser/session-client";
import {
  tabLabel,
  tabPresence,
  useInputState,
  useSession,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import { useState } from "react";
import { Image, ScrollView, StyleSheet, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Press } from "../../ui/press.tsx";
import { Sheet } from "../../ui/sheet.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { MemberDot } from "../members.tsx";
import { TabFavicon } from "../tabs/tab-favicon.tsx";

export interface TabSwitcherProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function TabSwitcher({ open, onOpenChange }: TabSwitcherProps) {
  const session = useSession();
  const { targets, selected } = useSessionSnapshot();
  const { changes } = useInputState();
  const close = () => onOpenChange(false);
  const newTab = () => {
    session.newTab();
    close();
  };

  return (
    <Sheet
      head={
        <View style={styles.head}>
          <Text size="base" weight="500">
            {targets.length === 1 ? "1 tab" : `${targets.length} tabs`}
          </Text>
          <Button
            icon="plus"
            title="New tab"
            variant="secondary"
            onPress={changes ? newTab : undefined}
          />
        </View>
      }
      isOpen={open}
      label="Tabs"
      onClose={close}
    >
      <TabCards
        selected={selected}
        targets={targets}
        onSelect={(tab) => {
          session.select(tab);
          close();
        }}
      />
    </Sheet>
  );
}

function TabCards({
  targets,
  selected,
  onSelect,
}: {
  readonly targets: readonly Target[];
  readonly selected: number | undefined;
  readonly onSelect: (tab: number) => void;
}) {
  const { edges } = useSurface();
  return (
    <ScrollView
      contentContainerStyle={[styles.cards, { paddingBottom: edges.bottom + 12 }]}
      style={styles.scrolled}
    >
      {targets.map((target) => (
        <TabCard
          key={target.tab}
          isActive={target.tab === selected}
          target={target}
          onSelect={() => onSelect(target.tab)}
        />
      ))}
    </ScrollView>
  );
}

function TabCard({
  target,
  isActive,
  onSelect,
}: {
  readonly target: Target;
  readonly isActive: boolean;
  readonly onSelect: () => void;
}) {
  const session = useSession();
  const { colors, radii } = useTheme();
  const { features, targetFaviconUrl } = useWorkbench();
  const { changes } = useInputState();
  const { presence } = useSessionSnapshot();
  const { watchers, holder } = tabPresence(target, features.presence ? presence : undefined);
  const title = tabLabel(target);
  const [now] = useState(Date.now);
  const shape = target.height > 0 ? target.width / target.height : CARD_SHAPE;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: isActive ? colors.primary : fade(colors.foreground, 0.1),
          borderRadius: radii.xl,
        },
      ]}
    >
      <View style={styles.name}>
        <TabFavicon src={targetFaviconUrl(target)} />
        <Text lines={1} size="xs" style={styles.title} weight="500">
          {title}
        </Text>
        <IconButton
          hidesLabel
          color={colors.mutedForeground}
          icon="close"
          label={`Close ${title}`}
          onPress={changes ? () => session.closeTab(target.tab) : undefined}
        />
      </View>
      <Press
        label={`Switch to ${title}`}
        role="tab"
        state={{ selected: isActive }}
        style={() => [styles.picture, { backgroundColor: colors.muted }]}
        onPress={onSelect}
      >
        <Image
          accessible={false}
          fadeDuration={0}
          source={{ uri: `${session.previewUrl(target.tab)}&shown=${now}` }}
          style={[
            { aspectRatio: shape },
            shape > CARD_SHAPE ? { height: "100%" } : { width: "100%" },
          ]}
        />
      </Press>
      <View style={styles.foot}>
        {target.mobile ? <Icon name="smartphone" color={colors.mutedForeground} size={12} /> : null}
        <Text lines={1} size="xs" style={styles.title} tone="mutedForeground">
          {hostOf(target.url)}
        </Text>
        {watchers.slice(0, 3).map((member) => (
          <MemberDot key={member.id} holds={member.id === holder} member={member} />
        ))}
      </View>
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
  scrolled: { flexGrow: 0 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 12, paddingHorizontal: 12 },
  card: { borderWidth: 2, flexBasis: "45%", flexGrow: 1, maxWidth: "48.4%", overflow: "hidden" },
  name: { alignItems: "center", flexDirection: "row", gap: 6, height: 40, paddingLeft: 10 },
  title: { flex: 1 },
  picture: { alignItems: "flex-start", aspectRatio: CARD_SHAPE, overflow: "hidden" },
  foot: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    height: 32,
    paddingHorizontal: 10,
  },
});
