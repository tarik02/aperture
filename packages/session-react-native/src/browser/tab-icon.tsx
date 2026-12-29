import type { Session, Target } from "@aperture-browser/session-client";
import { useState } from "react";
import { Image, StyleSheet } from "react-native";
import { Icon } from "./icon.tsx";
import { useColors } from "./theme.ts";

/** The icon of a tab's page; of any page, where it has none that is drawn here. */
export function TabIcon({
  session,
  target,
}: {
  readonly session: Session;
  readonly target: Target;
}) {
  const colors = useColors();
  const uri = session.faviconUrl(target);
  const [failed, setFailed] = useState<string | undefined>(undefined);

  if (uri === undefined || uri === failed) {
    return <Icon name="page" color={colors.faint} size={16} />;
  }
  return (
    <Image
      accessible={false}
      fadeDuration={0}
      source={{ uri }}
      style={styles.icon}
      onError={() => setFailed(uri)}
    />
  );
}

const styles = StyleSheet.create({
  // A page draws its icon for a light tab, and is shown on a dark one as well.
  icon: { backgroundColor: "rgba(255, 255, 255, 0.85)", borderRadius: 3, height: 16, width: 16 },
});
