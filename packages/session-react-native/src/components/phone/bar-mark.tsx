import { hostOf } from "@aperture-browser/session-client";
import { holdsTab, useSessionSnapshot, useWatchedTarget } from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Press } from "../../ui/press.tsx";
import type { Side } from "../../ui/side.ts";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { MemberDot } from "../members.tsx";
import { Comes, Glass } from "./glass.tsx";
import { useSwipe } from "./swipe.ts";

const SWIPED_AFTER = 8;
const MOST_MEMBERS = 3;

/** Stands for the bar while it is away. Swiped out of the picture it is gone as well. */
export function BarMark({
  side,
  isThere,
  onShow,
  onGone,
}: {
  readonly side: Side;
  readonly isThere: boolean;
  readonly onShow: () => void;
  readonly onGone: () => void;
}) {
  const { features } = useWorkbench();
  const { colors } = useTheme();
  const { room, edges, covered } = useSurface();
  const { presence, connection } = useSessionSnapshot();
  const watched = useWatchedTarget();
  const swipe = useSwipe(side, (isInward) => (isInward ? onShow() : onGone()), SWIPED_AFTER);
  const others =
    features.presence && connection.state === "open"
      ? (presence?.members.filter((member) => member.id !== presence.you) ?? [])
      : [];
  const isFoot = side === "bottom";

  return (
    <Comes
      from={12}
      isThere={isThere}
      side={side}
      style={
        isFoot
          ? {
              bottom: Math.max(2, edges.bottom, covered + 2),
              left: edges.left,
              right: edges.right,
            }
          : {
              bottom: edges.bottom,
              justifyContent: "center",
              top: edges.top,
              [side]: edges[side] + 2,
            }
      }
    >
      <Glass handlers={swipe} style={isFoot ? { maxWidth: room.width * 0.6 } : undefined}>
        <Press
          label="Show the bar"
          slop={4}
          style={() => (isFoot ? styles.foot : styles.rail)}
          onPress={onShow}
        >
          {isFoot ? (
            <Text lines={1} style={styles.host} weight="500">
              {watched === undefined ? "" : hostOf(watched.url)}
            </Text>
          ) : (
            <View style={[styles.grip, { backgroundColor: fade(colors.foreground, 0.4) }]} />
          )}
          {others.slice(0, MOST_MEMBERS).map((member) => (
            <MemberDot
              key={member.id}
              holds={presence !== undefined && holdsTab(presence, member)}
              member={member}
            />
          ))}
        </Press>
      </Glass>
    </Comes>
  );
}

const styles = StyleSheet.create({
  foot: { gap: 4, height: 24, justifyContent: "center", minWidth: 64, paddingHorizontal: 10 },
  rail: {
    flexDirection: "column",
    gap: 4,
    justifyContent: "center",
    minHeight: 64,
    paddingVertical: 10,
    width: 20,
  },
  host: { flexShrink: 1, fontSize: 11, lineHeight: 14 },
  grip: { borderRadius: 2, height: 24, width: 4 },
});
