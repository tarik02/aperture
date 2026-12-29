import type { Member, Presence, Target } from "@aperture-browser/session-client";
import {
  type Act,
  tabLabel,
  tabPresence,
  useInputState,
  useSession,
  useTabSound,
} from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { TOUCHED } from "../../platform.ts";
import { type Color, fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Press } from "../../ui/press.tsx";
import { Pulse } from "../../ui/pulse.tsx";
import { OFF, Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { MemberDot } from "../members.tsx";

const VISIBLE_WATCHERS = 3;
export const ASKS: Color = "#fe9a00";

export function TabAsides({
  target,
  presence,
  isHovered,
  tone,
}: {
  readonly target: Target;
  readonly presence: Presence | undefined;
  readonly isHovered: boolean;
  readonly tone: Color;
}) {
  const session = useSession();
  const { features } = useWorkbench();
  const { changes } = useInputState();
  const { sounds, muted, toggle } = useTabSound(target);
  const { watchers, holder, askedOfYou } = tabPresence(target, presence);
  const title = tabLabel(target);
  return (
    <>
      {askedOfYou ? (
        <View accessible accessibilityLabel="Someone asks you for this tab">
          <Pulse style={[styles.mark, { backgroundColor: ASKS }]} />
        </View>
      ) : null}
      {features.sound && (sounds || muted) ? (
        <TabButton
          color={tone}
          icon={muted ? "volumeOff" : "volume"}
          label={`${muted ? "Unmute" : "Mute"} ${title}`}
          onPress={toggle}
        />
      ) : null}
      {watchers.length > 0 ? <TabWatchers holder={holder} watchers={watchers} /> : null}
      <TabButton
        color={isHovered || TOUCHED ? tone : fade(tone, 0.55)}
        icon="close"
        label={`Close ${title}`}
        onPress={changes ? () => session.closeTab(target.tab) : undefined}
      />
    </>
  );
}

function TabButton({
  label,
  icon,
  color,
  onPress,
}: {
  readonly label: string;
  readonly icon: "close" | "volume" | "volumeOff";
  readonly color: Color;
  readonly onPress: Act;
}) {
  const { colors, radii } = useTheme();
  return (
    <Press
      keepsKeyboard
      label={label}
      slop={TOUCHED ? 10 : 0}
      style={({ isHovered, isPressed }) => [
        styles.button,
        {
          backgroundColor: isHovered || isPressed ? fade(colors.foreground, 0.08) : undefined,
          borderRadius: radii.sm,
        },
      ]}
      onPress={onPress}
    >
      <Icon name={icon} color={onPress === undefined ? fade(color, OFF) : color} size={12} />
    </Press>
  );
}

function TabWatchers({
  watchers,
  holder,
}: {
  readonly watchers: readonly Member[];
  readonly holder: number | undefined;
}) {
  const { colors } = useTheme();
  const visible = watchers.slice(0, VISIBLE_WATCHERS);
  const more = watchers.length - visible.length;
  return (
    <View style={styles.watchers}>
      {visible.map((member, at) => (
        <View key={member.id} style={at > 0 ? styles.overlapping : undefined}>
          <MemberDot holds={member.id === holder} member={member} />
        </View>
      ))}
      {more > 0 ? (
        <View style={[styles.more, { backgroundColor: colors.muted }]}>
          <Text size="tiny" style={styles.count}>
            +{more}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { borderRadius: 4, height: 8, width: 8 },
  button: { height: 20, justifyContent: "center", marginRight: -4, width: 20 },
  watchers: { alignItems: "center", flexDirection: "row" },
  overlapping: { marginLeft: -4 },
  more: { borderRadius: 8, height: 16, marginLeft: -4, paddingHorizontal: 4 },
  count: { fontSize: 8, lineHeight: 16 },
});
