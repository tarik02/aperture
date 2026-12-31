import {
  type UploadInProgress,
  type UploadsControl,
  uploadShown,
} from "@aperture-browser/workbench-core";
import { useEffect } from "react";
import { Animated, StyleSheet, useAnimatedValue, View } from "react-native";
import { useTheme } from "../../theme/theme.tsx";
import { FADES, useMove } from "../../ui/motion.tsx";
import { Spinner } from "../../ui/spinner.tsx";
import { Text } from "../../ui/text.tsx";
import { RowButton, styles as row } from "./file-row.tsx";

const GROWS_MS = 150;

export function UploadProgressRow({
  file,
  onCancel,
}: {
  readonly file: UploadInProgress;
  readonly onCancel: UploadsControl["cancel"];
}) {
  const { colors } = useTheme();
  const { name, loaded, total } = file;
  const move = useMove();
  const share = total > 0 ? loaded / total : 0;
  const shown = useAnimatedValue(share);
  useEffect(
    () => move(shown, share, { duration: GROWS_MS, easing: FADES, isLaidOut: true }),
    [move, shown, share],
  );
  return (
    <View style={styles.file}>
      <View style={styles.said}>
        <Spinner color={colors.mutedForeground} />
        <Text lines={1} style={row.name}>
          {name}
        </Text>
        <Text size="xs" style={row.fact} tone="mutedForeground">
          {uploadShown(file)}
        </Text>
        <RowButton
          icon="close"
          label={`Cancel the upload of ${name}`}
          onPress={() => onCancel(name)}
        />
      </View>
      <View style={[styles.track, { backgroundColor: colors.muted }]}>
        <Animated.View
          style={[
            styles.sent,
            {
              backgroundColor: colors.primary,
              width: shown.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
            },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  file: { gap: 4, paddingHorizontal: 6, paddingVertical: 4 },
  said: { alignItems: "center", flexDirection: "row", gap: 8 },
  track: { borderRadius: 2, height: 4, overflow: "hidden" },
  sent: { borderRadius: 2, height: 4 },
});
