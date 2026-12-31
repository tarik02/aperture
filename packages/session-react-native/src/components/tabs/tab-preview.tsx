import type { Target } from "@aperture-browser/session-client";
import { tabLabel, useSession } from "@aperture-browser/workbench-core";
import { useState } from "react";
import { Animated, Image, StyleSheet, useAnimatedValue, View } from "react-native";
import { useTheme } from "../../theme/theme.tsx";
import { HoverCardView } from "../../ui/hover-card.tsx";
import { FADES, useMove } from "../../ui/motion.tsx";
import { type Anchor, useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { TabAutoCloseNote } from "./tab-auto-close.tsx";

const PICTURE_WIDTH = 640;
const CARD_WIDTH = 320;
const MOST_PICTURES = 64;
const COMES_MS = 150;

const lastPictures = new Map<string, string>();

const remember = (key: string, uri: string) => {
  lastPictures.delete(key);
  lastPictures.set(key, uri);
  const [oldest] = lastPictures.keys();
  if (lastPictures.size > MOST_PICTURES && oldest !== undefined) {
    lastPictures.delete(oldest);
  }
};

export function TabPreview({
  target,
  anchor,
}: {
  readonly target: Target;
  readonly anchor: Anchor;
}) {
  const { room } = useSurface();
  return (
    <HoverCardView
      anchor={anchor}
      style={[styles.card, { width: Math.min(CARD_WIDTH, room.width - 32) }]}
    >
      <TabPicture key={target.tab} target={target} />
      <Text lines={1} size="xs" weight="500">
        {tabLabel(target)}
      </Text>
      <Text isMono lines={1} size="xs" tone="mutedForeground">
        {target.url || "about:blank"}
      </Text>
      <TabAutoCloseNote target={target} />
    </HoverCardView>
  );
}

function TabPicture({ target }: { readonly target: Target }) {
  const session = useSession();
  const { colors, radii } = useTheme();
  const picture = session.screenshotUrl(target.tab, PICTURE_WIDTH);
  const key = `${picture}\n${target.url}`;
  const [uri] = useState(() => {
    const url = new URL(picture);
    url.searchParams.set("at", String(Date.now()));
    return url.toString();
  });
  const [before] = useState(() => lastPictures.get(key));
  const move = useMove();
  const shown = useAnimatedValue(0);
  const page = {
    aspectRatio: target.height > 0 ? target.width / target.height : 16 / 9,
    width: "100%",
  } as const;
  return (
    <View style={[styles.picture, { backgroundColor: colors.muted, borderRadius: radii.md }]}>
      {before === undefined ? null : (
        <Image accessible={false} fadeDuration={0} source={{ uri: before }} style={page} />
      )}
      <Animated.Image
        accessible={false}
        fadeDuration={0}
        source={{ uri }}
        style={[styles.now, page, { opacity: shown }]}
        onLoad={() => {
          remember(key, uri);
          move(shown, 1, { duration: COMES_MS, easing: FADES });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8, padding: 8 },
  picture: { aspectRatio: 16 / 9, overflow: "hidden", width: "100%" },
  now: { left: 0, position: "absolute", top: 0 },
});
