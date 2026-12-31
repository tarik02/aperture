import { type Member, pictureBox } from "@aperture-browser/session-client";
import {
  automationName,
  useMemberPointers,
  useSessionSnapshot,
  useShownPointers,
  useWatchedTarget,
} from "@aperture-browser/workbench-core";
import { useEffect, useState } from "react";
import { Animated, StyleSheet, useAnimatedValue, View } from "react-native";
import { Icon } from "../ui/icon.tsx";
import { EVENLY, useMove } from "../ui/motion.tsx";
import { Text } from "../ui/text.tsx";
import { memberColor } from "./members.tsx";

export function MemberPointers() {
  const { presence, cursor } = useSessionSnapshot();
  const watched = useWatchedTarget();
  const pointers = useMemberPointers();
  const [isShown] = useShownPointers();
  const [stage, setStage] = useState({ width: 0, height: 0 });

  const box = watched === undefined ? stage : pictureBox(stage, watched);
  const scale = watched === undefined ? 1 : box.width / Math.max(watched.width, 1);
  return (
    <View
      style={styles.stage}
      onLayout={({ nativeEvent: { layout } }) =>
        setStage({ width: layout.width, height: layout.height })
      }
    >
      <View style={[styles.picture, box]}>
        {(isShown ? [...pointers] : []).map(([id, { tab, point }]) => {
          const member = presence?.members.find((one) => one.id === id);
          if (
            member === undefined ||
            tab !== watched?.tab ||
            (member.agent && (member.tab !== tab || cursor === "none"))
          ) {
            return null;
          }
          return <Pointer key={id} member={member} x={point.x * scale} y={point.y * scale} />;
        })}
      </View>
    </View>
  );
}

const FOLLOWS_MS = 75;

function Pointer({
  member,
  x,
  y,
}: {
  readonly member: Member;
  readonly x: number;
  readonly y: number;
}) {
  const move = useMove();
  const across = useAnimatedValue(x);
  const down = useAnimatedValue(y);
  // The automation's is told as it moves, every step of it.
  const duration = member.agent ? 0 : FOLLOWS_MS;
  useEffect(() => {
    move(across, x, { duration, easing: EVENLY });
    move(down, y, { duration, easing: EVENLY });
  }, [across, down, duration, move, x, y]);
  const color = memberColor(member);
  return (
    <Animated.View
      style={[styles.pointer, { transform: [{ translateX: across }, { translateY: down }] }]}
    >
      <Icon name="mousePointerFilled" color={color} />
      <View style={[styles.name, { backgroundColor: color }]}>
        <Text color="#ffffff" lines={1} size="tiny" weight="500">
          {member.agent ? automationName(member) : member.name}
        </Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  picture: { overflow: "hidden" },
  pointer: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 2,
    left: 0,
    position: "absolute",
    top: 0,
  },
  name: { borderRadius: 9, marginTop: 12, maxWidth: 128, paddingHorizontal: 6, paddingVertical: 2 },
});
