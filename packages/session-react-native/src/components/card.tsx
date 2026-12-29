import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import { Icon, type IconName } from "../ui/icon.tsx";
import { Spinner } from "../ui/spinner.tsx";
import { Text } from "../ui/text.tsx";

export interface CardProps {
  readonly icon?: IconName | undefined;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}

export function Card({ icon, title, description, children }: CardProps) {
  const { colors, radii } = useTheme();
  return (
    <View accessibilityLiveRegion="polite" style={styles.card}>
      <View style={styles.head}>
        <View style={[styles.icon, { backgroundColor: colors.muted, borderRadius: radii.lg }]}>
          {icon === undefined ? <Spinner /> : <Icon name={icon} />}
        </View>
        <Text style={styles.text} weight="500">
          {title}
        </Text>
        <Text style={styles.text} tone="mutedForeground">
          {description}
        </Text>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignItems: "center", gap: 16, maxWidth: 384, padding: 24 },
  head: { alignItems: "center", gap: 8 },
  icon: { alignItems: "center", height: 32, justifyContent: "center", marginBottom: 8, width: 32 },
  text: { textAlign: "center" },
});
