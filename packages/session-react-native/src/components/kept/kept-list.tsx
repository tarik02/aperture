import { formatStarted, type Kept } from "@aperture-browser/workbench-core";
import { useEffect } from "react";
import { Animated, FlatList, StyleSheet, useAnimatedValue, View } from "react-native";
import { TOUCHED } from "../../platform.ts";
import { useTheme } from "../../theme/theme.tsx";
import { FADES, useMove } from "../../ui/motion.tsx";
import { Press } from "../../ui/press.tsx";
import { Text } from "../../ui/text.tsx";
import { KeptFacts, KeptPicture } from "./kept-parts.tsx";

export const LIST_WIDTH = 288;
const ROW = TOUCHED ? 56 : 50;
const COMES_MS = 150;
const COMES_FROM = 16;

export interface KeptListProps {
  readonly kept: readonly Kept[];
  readonly showing: string | undefined;
  readonly top: number;
  readonly bottom: number;
  readonly right: number;
  readonly onView: (id: string) => void;
}

export function KeptList({ kept, showing, top, bottom, right, onView }: KeptListProps) {
  const { colors } = useTheme();
  const move = useMove();
  const shown = useAnimatedValue(0);
  useEffect(() => move(shown, 1, { duration: COMES_MS, easing: FADES }), [move, shown]);
  return (
    <Animated.View
      style={[
        styles.list,
        {
          backgroundColor: colors.popover,
          borderLeftColor: colors.border,
          opacity: shown,
          top,
          transform: [
            {
              translateX: shown.interpolate({ inputRange: [0, 1], outputRange: [COMES_FROM, 0] }),
            },
          ],
          width: LIST_WIDTH + right,
        },
      ]}
    >
      <FlatList
        contentContainerStyle={[
          styles.rows,
          { paddingBottom: bottom + PADDING, paddingRight: right + PADDING },
        ]}
        data={kept}
        getItemLayout={(_data, index) => ({ index, length: ROW, offset: PADDING + ROW * index })}
        keyExtractor={({ id }) => id}
        renderItem={({ item }) => (
          <KeptRow isShown={item.id === showing} kept={item} onPress={() => onView(item.id)} />
        )}
      />
    </Animated.View>
  );
}

function KeptRow({
  kept,
  isShown,
  onPress,
}: {
  readonly kept: Kept;
  readonly isShown: boolean;
  readonly onPress: () => void;
}) {
  const { colors, radii } = useTheme();
  const when = formatStarted(kept.at);
  return (
    <Press
      fill={{ rest: undefined, lit: colors.muted, isOn: isShown, radius: radii.md }}
      label={when}
      state={{ selected: isShown }}
      style={() => styles.row}
      onPress={onPress}
    >
      <KeptPicture kept={kept} />
      <View style={styles.said}>
        <Text lines={1} style={styles.when} tone="popoverForeground">
          {when}
        </Text>
        <KeptFacts kept={kept} />
      </View>
    </Press>
  );
}

const PADDING = 6;

const styles = StyleSheet.create({
  list: {
    borderLeftWidth: 1,
    bottom: 0,
    boxShadow: "0 10px 15px rgba(0, 0, 0, 0.1)",
    maxWidth: "100%",
    position: "absolute",
    right: 0,
  },
  rows: { padding: PADDING },
  row: { gap: 8, height: ROW, paddingHorizontal: 6 },
  said: { flex: 1 },
  when: { fontVariant: ["tabular-nums"] },
});
