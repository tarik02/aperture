import type { Member, Presence } from "@aperture-browser/session-client";
import {
  followedBy,
  holdsTab,
  memberLabel,
  membersInOrder,
  useSession,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import { useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, useAnimatedValue, View } from "react-native";
import { useOver } from "../over.ts";
import { TOUCHED } from "../platform.ts";
import type { Color } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { FADES, useMove } from "../ui/motion.tsx";
import { Popover } from "../ui/popover.tsx";
import { Press } from "../ui/press.tsx";
import { type Anchor, useSurface, type ViewRef } from "../ui/surface.tsx";
import { Text } from "../ui/text.tsx";
import { Tooltip } from "../ui/tooltip.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { MemberAvatar } from "./members.tsx";

const VISIBLE_MEMBERS = 5;
const OVERLAP = -8;
const SPREADS_MS = 200;

export interface SessionPresenceProps {
  readonly color: Color;
}

export function SessionPresence({ color }: SessionPresenceProps) {
  const { colors } = useTheme();
  const { locate } = useSurface();
  const { presence } = useSessionSnapshot();
  const [isOver, setOver] = useState(false);
  const over = useOver(setOver);
  const isSpread = isOver || TOUCHED;
  const move = useMove();
  const beside = useAnimatedValue(isSpread ? 0 : OVERLAP);
  useEffect(
    () =>
      move(beside, isSpread ? 0 : OVERLAP, {
        duration: SPREADS_MS,
        easing: FADES,
        isLaidOut: true,
      }),
    [beside, isSpread, move],
  );
  const button = useRef<ViewRef>(null);
  const [everyone, setEveryone] = useState<Anchor | undefined>(undefined);
  if (presence === undefined || presence.members.length === 0) {
    return null;
  }
  const members = membersInOrder(presence);
  const visible = members.slice(0, VISIBLE_MEMBERS);
  const more = members.length - visible.length;

  return (
    <View
      accessibilityLabel="Members of the session"
      style={styles.members}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
    >
      {more > 0 ? (
        <Press
          ref={button}
          label={`${more} more members`}
          style={() => [styles.more, { backgroundColor: color, borderColor: colors.border }]}
          onPress={() => setEveryone(locate(button.current))}
        >
          <Text size="tiny" tone="mutedForeground">
            +{more}
          </Text>
        </Press>
      ) : null}
      {visible.map((member, at) => (
        <Animated.View
          key={member.id}
          style={{
            marginLeft: at > 0 || more > 0 ? beside : 0,
            zIndex: visible.length - at,
          }}
        >
          <MemberButton member={member} presence={presence} ring={color} />
        </Animated.View>
      ))}
      <Popover
        anchor={everyone}
        label="Everyone in the session"
        placement="bottom-end"
        onClose={() => setEveryone(undefined)}
      >
        <Text size="xs" tone="mutedForeground" weight="500">
          Everyone
        </Text>
        <View style={styles.everyone}>
          {members.map((member) => (
            <MemberButton
              key={member.id}
              member={member}
              presence={presence}
              ring={colors.popover}
            />
          ))}
        </View>
      </Popover>
    </View>
  );
}

function MemberButton({
  member,
  presence,
  ring,
}: {
  readonly member: Member;
  readonly presence: Presence;
  readonly ring: Color;
}) {
  const session = useSession();
  const { colors } = useTheme();
  const follows = useWorkbench().features.tabs;
  const isFollowed = followedBy(presence) === member.id;
  const canFollow = follows && member.id !== presence.you;
  const label = memberLabel(member, presence, follows);
  const avatar = <MemberAvatar holds={holdsTab(presence, member)} member={member} ring={ring} />;
  return (
    <Tooltip label={label}>
      {canFollow ? (
        <Press
          keepsKeyboard
          label={label}
          state={{ selected: isFollowed }}
          style={() => [
            styles.member,
            isFollowed ? { boxShadow: `0 0 0 2px ${colors.primary}` } : undefined,
          ]}
          onPress={() => session.follow(isFollowed ? undefined : member.id)}
        >
          {avatar}
        </Press>
      ) : (
        <View accessible accessibilityLabel={label} style={styles.member}>
          {avatar}
        </View>
      )}
    </Tooltip>
  );
}

const styles = StyleSheet.create({
  members: { alignItems: "center", flexDirection: "row", paddingHorizontal: 8 },
  member: {
    alignItems: "center",
    borderRadius: 14,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  more: {
    borderRadius: 14,
    borderWidth: 1,
    height: 28,
    justifyContent: "center",
    width: 28,
    zIndex: VISIBLE_MEMBERS + 1,
  },
  everyone: { flexDirection: "row", flexWrap: "wrap", gap: 4, maxWidth: 256 },
});
