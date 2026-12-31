import type { Session, Target } from "@aperture-browser/session-client";
import { StyleSheet, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import { AddressField } from "./address.tsx";
import { IconButton } from "./press.tsx";
import { SIZES, useColors } from "./theme.ts";

export interface ToolbarProps {
  readonly session: Session;
  readonly watched: Target | undefined;
}

/** Where the watched tab is and where it goes, where there is room for all of it. */
export function Toolbar({ session, watched }: ToolbarProps) {
  const colors = useColors();
  const { features, muted } = useSessionSnapshot(session);
  const changes = features.tabs.write && watched !== undefined;
  const isMuted = watched !== undefined && muted.includes(watched.tab);

  return (
    <View style={[styles.bar, { backgroundColor: colors.back, borderBottomColor: colors.line }]}>
      <IconButton
        name="Back"
        icon="back"
        disabled={!changes || !watched.goesBack}
        onPress={() => session.go({ along: "back" })}
      />
      <IconButton
        name="Forward"
        icon="forward"
        disabled={!changes || !watched.goesForward}
        onPress={() => session.go({ along: "forward" })}
      />
      <IconButton
        name="Reload"
        icon="reload"
        disabled={!changes}
        onPress={() => session.go({ along: "reload" })}
      />
      <AddressField
        key={watched?.tab}
        editable={changes}
        session={session}
        style={styles.address}
        watched={watched}
      />
      {watched !== undefined && features.sound.read && (watched.sounds || isMuted) ? (
        <IconButton
          name={isMuted ? "Unmute tab" : "Mute tab"}
          icon={isMuted ? "muted" : "sound"}
          onPress={() => session.setMuted(watched.tab, !isMuted)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 2,
    height: SIZES.button + 12,
    paddingHorizontal: 6,
  },
  address: { borderRadius: 8, height: SIZES.button, marginHorizontal: 4, paddingHorizontal: 12 },
});
