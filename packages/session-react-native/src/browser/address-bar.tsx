import { addressOf, type Session, type Target } from "@aperture-browser/session-client";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { useSessionSnapshot } from "../hooks.ts";
import { Press, useColors } from "./parts.tsx";

const NEW_TAB = "chrome://newtab/";

export interface AddressBarProps {
  readonly session: Session;
  /** The watched tab. What is typed is for it: another one is another bar, by its key. */
  readonly watched: Target;
}

/** Where the watched tab is, and where it goes. */
export function AddressBar({ session, watched }: AddressBarProps) {
  const colors = useColors();
  const { features, muted } = useSessionSnapshot(session);
  /** What is typed and not sent yet. */
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const changes = features.tabs.write;
  const isMuted = muted.includes(watched.tab);

  const submit = () => {
    const typed = draft?.trim() ?? "";
    if (typed !== "") {
      session.go({ url: addressOf(typed) });
    }
    setDraft(undefined);
  };

  return (
    <View style={[styles.row, { borderBottomColor: colors.line }]}>
      <Press
        name="Back"
        sign="←"
        disabled={!changes || !watched.goesBack}
        onPress={() => session.go({ along: "back" })}
      />
      <Press
        name="Forward"
        sign="→"
        disabled={!changes || !watched.goesForward}
        onPress={() => session.go({ along: "forward" })}
      />
      <Press
        name="Reload"
        sign="↻"
        disabled={!changes}
        onPress={() => session.go({ along: "reload" })}
      />
      <TextInput
        accessibilityLabel="Address"
        autoCapitalize="none"
        autoCorrect={false}
        editable={changes}
        inputMode="url"
        placeholder="Search or enter an address"
        placeholderTextColor={colors.faint}
        selectTextOnFocus
        style={[styles.address, { backgroundColor: colors.bar, color: colors.text }]}
        value={draft ?? (watched.url === NEW_TAB ? "" : watched.url)}
        onBlur={() => setDraft(undefined)}
        onChangeText={setDraft}
        onSubmitEditing={submit}
      />
      {features.sound.read && (watched.sounds || isMuted) ? (
        <Press
          name={isMuted ? "Unmute tab" : "Mute tab"}
          sign={isMuted ? "Unmute" : "Mute"}
          onPress={() => session.setMuted(watched.tab, !isMuted)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 4,
    minHeight: 40,
    paddingHorizontal: 6,
  },
  address: { borderRadius: 8, flex: 1, height: 32, paddingHorizontal: 10, paddingVertical: 0 },
});
