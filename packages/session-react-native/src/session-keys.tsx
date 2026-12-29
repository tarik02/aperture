import type { Session } from "@aperture-browser/session-client";
import { type ComponentRef, type Ref, useImperativeHandle, useRef, useState } from "react";
import { Platform, StyleSheet, TextInput } from "react-native";
import { TOUCHED } from "./platform.ts";
import { changeOf } from "./written.ts";

export interface SessionKeysHandle {
  /** Gives the keyboard to the session, which brings one up on a phone. */
  readonly focus: () => void;
  readonly blur: () => void;
}

export interface SessionKeysProps {
  readonly session: Session;
  readonly ref?: Ref<SessionKeysHandle> | undefined;
}

/** A field has something to erase at all times, or a phone tells of no Backspace. */
const REST = " ";
/** A field with more text than this begins anew. */
const LONGEST = 200;

const isMac = Platform.OS === "macos";

/** A key as a desktop tells of it, with more than React Native's types know. */
interface DesktopKey {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/** Whether a key writes, which the field then tells: it knows the layout and input methods. */
const writes = ({ key, ctrlKey, altKey, metaKey }: DesktopKey) =>
  Array.from(key).length === 1 && !ctrlKey && !metaKey && (!altKey || isMac);

/**
 * Takes the keyboard without showing: what is written into it goes to the session as text,
 * and what else is pressed as keys.
 */
export function SessionKeys({ session, ref }: SessionKeysProps) {
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState(REST);
  /**
   * What the field was last told to have. Several changes come before it is drawn again
   * when somebody writes fast, and each is of the one before it.
   */
  const last = useRef(REST);
  const keep = (now: string) => {
    last.current = now === "" || now.length > LONGEST ? REST : now;
    setText(last.current);
  };
  /** The key that is down went to the session: what it does to the field is not said again. */
  const sent = useRef(false);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        // Android hides the keyboard of a field that keeps the focus, and has it back for none.
        if (TOUCHED && field.current?.isFocused() === true) {
          field.current.blur();
        }
        field.current?.focus();
      },
      blur: () => field.current?.blur(),
    }),
    [],
  );

  const changed = (now: string) => {
    const before = last.current;
    keep(now);
    if (sent.current) {
      return;
    }
    const { erased, written } = changeOf(before, now, !TOUCHED);
    for (let at = 0; at < erased; at += 1) {
      session.input.press("Backspace");
    }
    if (written !== "") {
      session.input.text(written);
    }
  };

  const pressed = (key: DesktopKey) => {
    sent.current = false;
    if (writes(key)) {
      return;
    }
    sent.current = true;
    if (key.code === "KeyV" && (isMac ? key.metaKey : key.ctrlKey)) {
      void session.paste();
      return;
    }
    if (key.key === "Escape") {
      session.dismissMenu();
    }
    session.input.press(key.code, key);
  };

  const desktop = {
    onKeyDown: ({ nativeEvent }: { readonly nativeEvent: DesktopKey }) => pressed(nativeEvent),
    onKeyUp: () => {
      sent.current = false;
    },
  };

  return (
    <TextInput
      ref={field}
      accessibilityLabel="Keyboard of the session"
      autoCapitalize="none"
      autoComplete="off"
      autoCorrect={false}
      caretHidden
      disableFullscreenUI
      contextMenuHidden
      importantForAutofill="no"
      spellCheck={false}
      submitBehavior="submit"
      style={styles.field}
      value={text}
      onChangeText={changed}
      onBlur={() => {
        sent.current = false;
        keep(REST);
        session.input.releaseKeys();
      }}
      // A desktop tells of Enter as of any key.
      onSubmitEditing={TOUCHED ? () => session.input.press("Enter") : undefined}
      {...(TOUCHED ? {} : desktop)}
    />
  );
}

const styles = StyleSheet.create({
  // Not of no size: a system gives the keyboard to nothing that is not there.
  field: { position: "absolute", top: 0, left: 0, width: 1, height: 1, padding: 0, opacity: 0 },
});
