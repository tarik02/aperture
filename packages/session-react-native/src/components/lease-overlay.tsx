import type { Member } from "@aperture-browser/session-client";
import {
  ANSWER_WITHIN_SECONDS,
  holderName,
  takesAtOnce,
  useAnswerTime,
  useLease,
  useSession,
} from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { type Color, fade } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Button } from "../ui/button.tsx";
import { Icon } from "../ui/icon.tsx";
import { Text } from "../ui/text.tsx";
import { MemberAvatar } from "./members.tsx";

const ASKS: Color = "#fe9a00";

export function LeaseOverlay() {
  const session = useSession();
  const { colors } = useTheme();
  const lease = useLease();
  const { state, holder, asker } = lease;

  if (state === "asked-of-you") {
    return (
      <LeaseRequest
        key={asker?.id}
        asker={asker}
        onAllow={() => session.lease("allow")}
        onKeep={() => session.lease("keep")}
      />
    );
  }
  if (state !== "theirs" && state !== "theirs-asked" && state !== "you-asked") {
    return null;
  }

  const takes = takesAtOnce(lease);
  return (
    <View pointerEvents="box-none" style={styles.over}>
      <View
        accessibilityLiveRegion="polite"
        style={[
          styles.pill,
          { backgroundColor: fade(colors.popover, 0.95), borderColor: colors.border },
        ]}
      >
        {holder === undefined ? null : <MemberAvatar holds member={holder} ring={colors.popover} />}
        <Text lines={1} size="xs" style={styles.held}>
          <Text size="xs" weight="500">
            {holderName(lease, true)}
          </Text>
          {" holds this tab"}
        </Text>
        {state === "you-asked" ? (
          <View style={[styles.asked, { backgroundColor: colors.muted }]}>
            <Icon name="hourglass" color={colors.mutedForeground} size={12} />
            <Text size="xs" tone="mutedForeground">
              Asked
            </Text>
          </View>
        ) : (
          <Button
            isRound
            icon="hand"
            size="xs"
            title={takes ? "Take the lease" : "Ask for the lease"}
            variant="secondary"
            onPress={state === "theirs-asked" && !takes ? undefined : () => session.lease("take")}
          />
        )}
      </View>
    </View>
  );
}

function LeaseRequest({
  asker,
  onAllow,
  onKeep,
}: {
  readonly asker: Member | undefined;
  readonly onAllow: () => void;
  readonly onKeep: () => void;
}) {
  const { colors, radii } = useTheme();
  const left = useAnswerTime();
  return (
    <View pointerEvents="box-none" style={styles.over}>
      <View
        accessibilityLabel="Someone asks for this tab"
        accessibilityLiveRegion="assertive"
        style={[
          styles.request,
          {
            backgroundColor: colors.popover,
            borderColor: fade(ASKS, 0.6),
            borderRadius: radii.xl,
            boxShadow: `0 0 0 4px ${fade(ASKS, 0.25)}, 0 20px 25px rgba(0, 0, 0, 0.1)`,
          },
        ]}
      >
        <View style={styles.asking}>
          {asker === undefined ? (
            <Icon name="hand" color={ASKS} size={24} />
          ) : (
            <MemberAvatar member={asker} ring={ASKS} />
          )}
          <View style={styles.words}>
            <Text weight="500">{asker?.name ?? "Someone"} asks for this tab</Text>
            <Text size="xs" tone="mutedForeground">
              You hold its lease. It goes to them in{" "}
              <Text size="xs" weight="500">
                {left} s
              </Text>{" "}
              unless you keep it.
            </Text>
          </View>
        </View>
        <View
          style={[
            styles.answers,
            { backgroundColor: fade(colors.muted, 0.4), borderTopColor: colors.border },
          ]}
        >
          <Button title="Keep" variant="outline" onPress={onKeep} />
          <Button title="Allow" onPress={onAllow} />
        </View>
        <View style={[styles.time, { width: `${(left / ANSWER_WITHIN_SECONDS) * 100}%` }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  over: { alignItems: "center", left: 8, position: "absolute", right: 8, top: 8 },
  pill: {
    alignItems: "center",
    borderRadius: 24,
    borderWidth: 1,
    boxShadow: "0 4px 6px rgba(0, 0, 0, 0.1)",
    flexDirection: "row",
    gap: 8,
    maxWidth: "100%",
    paddingLeft: 6,
    paddingRight: 4,
    paddingVertical: 4,
  },
  held: { flexShrink: 1 },
  asked: {
    alignItems: "center",
    borderRadius: 12,
    flexDirection: "row",
    gap: 4,
    height: 24,
    paddingHorizontal: 8,
  },
  request: { borderWidth: 1, marginTop: 4, maxWidth: "100%", overflow: "hidden", width: 352 },
  asking: { alignItems: "flex-start", flexDirection: "row", gap: 12, padding: 12 },
  words: { flex: 1, gap: 2 },
  answers: {
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 8,
    justifyContent: "flex-end",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  time: { backgroundColor: ASKS, height: 2 },
});
