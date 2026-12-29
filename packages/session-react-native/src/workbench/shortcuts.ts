import {
  type Act,
  type BrowserActs,
  useBrowserActs,
  useInputState,
  useSession,
  useSessionSnapshot,
  useWatchedTarget,
} from "@aperture-browser/workbench-core";
import { useEffect, useEffectEvent } from "react";
import { type KeyDownEvent, Platform } from "react-native";
import { TOUCHED } from "../platform.ts";
import { useWorkbench } from "./context.tsx";

const isMac = Platform.OS === "macos";

const MODIFIERS = ["ctrlKey", "shiftKey", "altKey", "metaKey"] as const;
type Modifier = (typeof MODIFIERS)[number];

const MOD: Modifier = isMac ? "metaKey" : "ctrlKey";

interface Shortcut {
  readonly code: string;
  readonly held: readonly Modifier[];
  readonly act: Act;
}

const shortcutsOf = (acts: BrowserActs, focusAddress: Act): readonly Shortcut[] => [
  { code: "KeyT", held: [MOD], act: acts.newTab },
  { code: "KeyW", held: [MOD], act: acts.closeTab },
  { code: "Tab", held: ["ctrlKey"], act: acts.nextTab },
  { code: "Tab", held: ["ctrlKey", "shiftKey"], act: acts.previousTab },
  ...acts.numberedTabs.map((act, at) => ({ code: `Digit${at + 1}`, held: [MOD], act })),
  { code: "KeyL", held: [MOD], act: focusAddress },
  { code: "KeyR", held: [MOD], act: acts.reload },
  { code: "F5", held: [], act: acts.reload },
  isMac
    ? { code: "BracketLeft", held: [MOD], act: acts.back }
    : { code: "ArrowLeft", held: ["altKey"], act: acts.back },
  isMac
    ? { code: "BracketRight", held: [MOD], act: acts.forward }
    : { code: "ArrowRight", held: ["altKey"], act: acts.forward },
];

export function useBrowserShortcuts(): (event: KeyDownEvent) => void {
  const { features, addressRef } = useWorkbench();
  const { changes } = useInputState();
  const focusAddress =
    features.addressBar && changes ? () => addressRef.current?.focus() : undefined;
  const shortcuts = shortcutsOf(useBrowserActs(), focusAddress);

  return (event) => {
    const { nativeEvent } = event;
    const pressed = shortcuts.find(
      ({ code, held }) =>
        code === nativeEvent.code &&
        MODIFIERS.every((modifier) => nativeEvent[modifier] === held.includes(modifier)),
    );
    if (pressed?.act === undefined || nativeEvent.isComposing === true) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (nativeEvent.repeat !== true) {
      pressed.act();
    }
  };
}

const NEW_TABS = ["chrome://newtab/", "about:blank"];

export function useKeyboardOfTab() {
  const session = useSession();
  const { addressRef, focusSession } = useWorkbench();
  const { selected, features } = useSessionSnapshot();
  const watched = useWatchedTarget();

  const focus = useEffectEvent(() => {
    if (TOUCHED || watched === undefined) {
      return;
    }
    if (NEW_TABS.includes(watched.url) && addressRef.current !== null) {
      addressRef.current.focus();
    } else {
      focusSession();
    }
  });
  useEffect(() => focus(), [session, selected, features.input.write]);
}
