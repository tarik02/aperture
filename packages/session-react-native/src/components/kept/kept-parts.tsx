import {
  type Kept,
  keptFacts,
  keptPreview,
  keptSize,
  recordingOutcome,
  useSession,
} from "@aperture-browser/workbench-core";
import { useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { type Color, fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Spinner } from "../../ui/spinner.tsx";
import { Text } from "../../ui/text.tsx";

const WIDTH = 64;
const HEIGHT = 36;
const FINISHED: Color = "#009966";

export function KeptPicture({ kept }: { readonly kept: Kept }) {
  const { colors } = useTheme();
  const session = useSession();
  const [isFailed, setFailed] = useState(false);
  const preview = keptPreview(kept, session.fileUrl);
  const size = keptSize(kept);
  // A page that is taller shows its head.
  const height = size === undefined ? HEIGHT : Math.max(HEIGHT, (WIDTH * size.height) / size.width);
  return (
    <View
      style={[
        styles.picture,
        {
          backgroundColor: colors.muted,
          boxShadow: `0 0 0 1px ${fade(colors.foreground, 0.1)}`,
          justifyContent: height > HEIGHT ? "flex-start" : "center",
        },
      ]}
    >
      {preview === undefined || isFailed ? (
        <Icon name={kept.kind === "recording" ? "film" : "camera"} color={colors.mutedForeground} />
      ) : (
        <Image
          accessible={false}
          fadeDuration={0}
          source={{ uri: preview }}
          style={{ height, width: WIDTH }}
          onError={() => setFailed(true)}
        />
      )}
    </View>
  );
}

export function KeptFacts({ kept }: { readonly kept: Kept }) {
  return (
    <View style={styles.facts}>
      {kept.kind === "recording" ? <Outcome recording={kept.recording} /> : null}
      <Text lines={1} size="xs" style={styles.said} tone="mutedForeground">
        {keptFacts(kept)}
      </Text>
    </View>
  );
}

function Outcome({ recording }: Pick<Extract<Kept, { kind: "recording" }>, "recording">) {
  const { colors } = useTheme();
  switch (recordingOutcome(recording)) {
    case "Editing": {
      return <Spinner color={colors.mutedForeground} size={12} />;
    }
    case "Finished": {
      return <Icon name="circleCheck" color={FINISHED} size={12} />;
    }
    default: {
      return <Icon name="circleAlert" color={colors.destructive} size={12} />;
    }
  }
}

const styles = StyleSheet.create({
  picture: {
    alignItems: "center",
    borderRadius: 4,
    height: HEIGHT,
    overflow: "hidden",
    width: WIDTH,
  },
  facts: { alignItems: "center", flexDirection: "row", gap: 4 },
  said: { flexShrink: 1, fontVariant: ["tabular-nums"] },
});
