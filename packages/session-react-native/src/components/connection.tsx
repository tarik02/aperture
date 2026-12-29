import { StyleSheet, View } from "react-native";
import type { ShownConnection } from "../session.tsx";
import { fade } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { Button } from "../ui/button.tsx";
import { Spinner } from "../ui/spinner.tsx";
import { Text } from "../ui/text.tsx";
import { Card } from "./card.tsx";

export interface ConnectionOverlayProps {
  readonly connection: ShownConnection;
  readonly reconnect: (() => void) | undefined;
}

export function ConnectionOverlay({
  connection: { state, reason },
  reconnect,
}: ConnectionOverlayProps) {
  const { colors } = useTheme();
  if (state === "open") {
    return null;
  }
  if (state === "connecting") {
    return <Waiting text="Connecting to the session" />;
  }
  return (
    <View style={[styles.over, { backgroundColor: fade(colors.background, 0.8) }]}>
      <Card
        description={reason || "The connection to the session closed."}
        icon="unplug"
        title="Disconnected from the session"
      >
        {reconnect === undefined ? null : (
          <Button icon="rotate" title="Reconnect" onPress={reconnect} />
        )}
      </Card>
    </View>
  );
}

export function Waiting({ text }: { readonly text: string }) {
  const { colors } = useTheme();
  return (
    <View pointerEvents="none" style={styles.over}>
      <Spinner color={colors.mutedForeground} size={20} />
      <Text tone="mutedForeground">{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  over: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    gap: 8,
    justifyContent: "center",
  },
});
