import type { Member } from "@aperture-browser/session-client";
import { memberInitials, memberTint } from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { type Color, colorOfOklch } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Icon } from "../ui/icon.tsx";
import { Text } from "../ui/text.tsx";

const WHITE: Color = "#ffffff";
const HOLDS: Color = "#00bc7d";

export const memberColor = (member: Member): Color => colorOfOklch(memberTint(member));

export interface MemberAvatarProps {
  readonly member: Member;
  readonly holds?: boolean | undefined;
  readonly ring?: Color | undefined;
}

export function MemberAvatar({ member, holds = false, ring }: MemberAvatarProps) {
  const { colors } = useTheme();
  const around = ring ?? colors.background;
  return (
    <View
      style={[
        styles.avatar,
        { backgroundColor: memberColor(member), boxShadow: `0 0 0 2px ${around}` },
      ]}
    >
      {member.agent ? (
        <Icon name="bot" color={WHITE} size={14} />
      ) : (
        <Text color={WHITE} size="tiny" weight="500">
          {memberInitials(member.name)}
        </Text>
      )}
      {holds ? <View style={[styles.badge, { boxShadow: `0 0 0 2px ${around}` }]} /> : null}
    </View>
  );
}

export function MemberDot({ member, holds }: { readonly member: Member; readonly holds: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={`${member.name} ${holds ? "holds" : "watches"} this tab`}
      style={[
        styles.dot,
        {
          backgroundColor: memberColor(member),
          boxShadow: holds ? `0 0 0 2px ${HOLDS}` : `0 0 0 1px ${colors.background}`,
        },
      ]}
    >
      {member.agent ? (
        <Icon name="bot" color={WHITE} size={10} />
      ) : (
        <Text color={WHITE} style={styles.initial} weight="600">
          {memberInitials(member.name).slice(0, 1)}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: "center",
    borderRadius: 12,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  badge: {
    backgroundColor: HOLDS,
    borderRadius: 5,
    bottom: 0,
    height: 10,
    position: "absolute",
    right: 0,
    width: 10,
  },
  dot: { alignItems: "center", borderRadius: 8, height: 16, justifyContent: "center", width: 16 },
  initial: { fontSize: 8, lineHeight: 10 },
});
