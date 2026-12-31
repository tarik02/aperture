import { hostOf, type Target } from "@aperture-browser/session-client";
import {
  type Act,
  automationName,
  tabLabel,
  useSession,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import { useEffect, useState } from "react";
import { Animated, Image, StyleSheet, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../../ui/button.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Press } from "../../ui/press.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { MemberDot } from "../members.tsx";
import { TabFavicon } from "../tabs/tab-favicon.tsx";
import type { CardPlaces } from "./cards.ts";
import { type CardDragOptions, useCardDrag } from "./use-card-drag.ts";

const MOST_WATCHERS = 3;

export interface TabCardProps extends Omit<CardDragOptions, "canClose" | "onClose" | "width"> {
  readonly target: Target;
  readonly size: Pick<CardPlaces, "width" | "height" | "pictureHeight">;
  readonly isActive: boolean;
  readonly isSeen: boolean;
  readonly onSelect: () => void;
  readonly onClose: Act;
}

export function TabCard({
  target,
  size,
  isActive,
  isSeen,
  onSelect,
  onClose,
  ...drag
}: TabCardProps) {
  const { colors, radii } = useTheme();
  const { targetFaviconUrl } = useWorkbench();
  const { isDragged } = drag;
  const { panHandlers, hold, letGo, style } = useCardDrag({
    ...drag,
    width: size.width,
    canClose: onClose !== undefined,
    onClose: () => onClose?.(),
  });
  const title = tabLabel(target);
  const ring = isActive || isDragged ? colors.primary : fade(colors.foreground, 0.1);

  return (
    <Animated.View
      {...panHandlers}
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderRadius: radii.xl,
          boxShadow: `0 0 0 ${isActive || isDragged ? 2 : 1}px ${ring}${isDragged ? ", 0 12px 24px rgba(0, 0, 0, 0.2)" : ""}`,
          height: size.height,
          width: size.width,
          zIndex: isDragged ? 1 : 0,
        },
        style,
      ]}
    >
      <Press
        label={`Switch to ${title}`}
        role="tab"
        state={{ selected: isActive }}
        style={() => styles.whole}
        onLongPress={hold}
        onPress={onSelect}
        onPressOut={letGo}
      >
        <View style={styles.name}>
          <TabFavicon src={targetFaviconUrl(target)} />
          <Text lines={1} size="xs" style={styles.title} weight="500">
            {title}
          </Text>
        </View>
        <View
          style={{
            backgroundColor: colors.muted,
            height: size.pictureHeight,
            overflow: "hidden",
          }}
        >
          <TabPicture isAsked={isSeen} size={size} target={target} />
        </View>
        <CardFoot target={target} />
      </Press>
      <View style={styles.close}>
        <IconButton
          hidesLabel
          color={colors.mutedForeground}
          icon="close"
          label={`Close ${title}`}
          onPress={onClose}
        />
      </View>
    </Animated.View>
  );
}

function CardFoot({ target }: { readonly target: Target }) {
  const { colors } = useTheme();
  const { features } = useWorkbench();
  const snapshot = useSessionSnapshot();
  const presence = features.presence ? snapshot.presence : undefined;
  const members = presence?.members ?? [];
  const holds = presence?.held.find(({ tab }) => tab === target.tab)?.holder;
  const holder = members.find(({ id }) => id === holds);
  return (
    <View style={styles.foot}>
      {target.mobile ? <Icon name="smartphone" color={colors.mutedForeground} size={12} /> : null}
      <Text lines={1} style={[styles.small, styles.title]} tone="mutedForeground">
        {hostOf(target.url)}
      </Text>
      {holder === undefined ? null : (
        <View style={styles.holder}>
          <MemberDot holds member={holder} />
          <Text lines={1} style={[styles.small, styles.shrinks]}>
            {holder.id === presence?.you
              ? "You"
              : holder.agent
                ? automationName(holder)
                : holder.name}
          </Text>
        </View>
      )}
      {members
        .filter(({ id, tab }) => tab === target.tab && id !== holds)
        .slice(0, MOST_WATCHERS)
        .map((member) => (
          <MemberDot key={member.id} holds={false} member={member} />
        ))}
    </View>
  );
}

const PICTURE_EVERY_MS = 4000;

function TabPicture({
  target,
  size: { width, pictureHeight },
  isAsked,
}: {
  readonly target: Target;
  readonly size: Pick<CardPlaces, "width" | "pictureHeight">;
  readonly isAsked: boolean;
}) {
  const session = useSession();
  const [pictures, setPictures] = useState<readonly number[]>([]);
  useEffect(() => {
    if (!isAsked) {
      return undefined;
    }
    const ask = () => setPictures((before) => [...before.slice(-1), Date.now()]);
    ask();
    const timer = setInterval(ask, PICTURE_EVERY_MS);
    return () => clearInterval(timer);
  }, [isAsked]);
  const scale = Math.max(
    width / Math.max(target.width, 1),
    pictureHeight / Math.max(target.height, 1),
  );
  return pictures.map((at) => (
    <Image
      key={at}
      accessible={false}
      fadeDuration={0}
      source={{ uri: `${session.previewUrl(target.tab)}&shown=${at}` }}
      style={[styles.picture, { height: target.height * scale, width: target.width * scale }]}
      onLoad={() => setPictures((before) => before.filter((one) => one >= at))}
    />
  ));
}

const styles = StyleSheet.create({
  card: { left: 0, overflow: "hidden", position: "absolute", top: 0 },
  whole: { alignItems: "stretch", flex: 1, flexDirection: "column" },
  name: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    height: 40,
    paddingLeft: 10,
    paddingRight: 40,
  },
  title: { flex: 1 },
  close: { position: "absolute", right: 0, top: 0 },
  picture: { left: 0, position: "absolute", top: 0 },
  foot: { alignItems: "center", flexDirection: "row", gap: 6, height: 32, paddingHorizontal: 10 },
  small: { fontSize: 11, lineHeight: 14 },
  holder: { alignItems: "center", flexDirection: "row", gap: 4, maxWidth: "60%" },
  shrinks: { flexShrink: 1 },
});
