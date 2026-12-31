import { useState } from "react";
import { Image, StyleSheet } from "react-native";
import { useTheme } from "../../theme/theme.tsx";
import { Icon } from "../../ui/icon.tsx";

export function TabFavicon({ src }: { readonly src: string | undefined }) {
  const { colors, isDark } = useTheme();
  const [failed, setFailed] = useState<string | undefined>(undefined);

  if (src === undefined || src === failed) {
    return <Icon name="globe" color={colors.mutedForeground} size={16} />;
  }
  return (
    <Image
      accessible={false}
      fadeDuration={0}
      source={{ uri: src }}
      // A page draws its icon for a light tab or for a dark one, and is shown on either.
      style={[styles.icon, isDark ? styles.onDark : undefined]}
      onError={() => setFailed(src)}
    />
  );
}

const styles = StyleSheet.create({
  icon: { borderRadius: 3, height: 16, width: 16 },
  onDark: {
    backgroundColor: "rgba(255, 255, 255, 0.85)",
    boxShadow: "0 0 0 1px rgba(255, 255, 255, 0.85)",
  },
});
