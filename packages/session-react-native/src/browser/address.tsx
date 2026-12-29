import { addressOf, type Session, type Target } from "@aperture-browser/session-client";
import { useState } from "react";
import { type StyleProp, StyleSheet, TextInput, type TextStyle } from "react-native";
import { SIZES, useColors } from "./theme.ts";

const NEW_TAB = "chrome://newtab/";

/** Where a tab is, as its address is shown: a new tab is nowhere yet. */
export const placeOf = (target: Target | undefined) =>
  target === undefined || target.url === NEW_TAB ? "" : target.url;

export interface AddressFieldProps {
  readonly session: Session;
  /** The watched tab. What is typed is for it: another one is another field, by its key. */
  readonly watched: Target | undefined;
  readonly editable: boolean;
  readonly autoFocus?: boolean | undefined;
  readonly style?: StyleProp<TextStyle>;
  /** The field was left, with what was typed gone to or not. */
  readonly onDone?: (() => void) | undefined;
}

/** The address, typed to go somewhere else. */
export function AddressField({
  session,
  watched,
  editable,
  autoFocus = false,
  style,
  onDone,
}: AddressFieldProps) {
  const colors = useColors();
  /** What is typed and not sent yet. */
  const [draft, setDraft] = useState<string | undefined>(undefined);

  return (
    <TextInput
      accessibilityLabel="Address"
      autoCapitalize="none"
      autoComplete="off"
      autoCorrect={false}
      autoFocus={autoFocus}
      editable={editable}
      inputMode="url"
      placeholder="Search or type an address"
      placeholderTextColor={colors.faint}
      returnKeyType="go"
      selectTextOnFocus
      style={[styles.field, { backgroundColor: colors.fill, color: colors.text }, style]}
      value={draft ?? placeOf(watched)}
      onBlur={() => {
        setDraft(undefined);
        onDone?.();
      }}
      onChangeText={setDraft}
      onSubmitEditing={() => {
        const typed = draft?.trim() ?? "";
        if (typed !== "") {
          session.go({ url: addressOf(typed) });
        }
        setDraft(undefined);
      }}
    />
  );
}

const styles = StyleSheet.create({
  field: {
    flex: 1,
    fontSize: SIZES.text,
    includeFontPadding: false,
    paddingVertical: 0,
    textAlignVertical: "center",
  },
});
