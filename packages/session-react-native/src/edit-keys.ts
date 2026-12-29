import { useEffect, useEffectEvent, useId, useState } from "react";
import { Platform } from "react-native";

/** A key as a desktop tells of it, with more than React Native's types know. */
export interface DesktopKey {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/** `Shortcut` of `@react-native-gpui/core/desktop`: its keys go before those of the app's menu. */
export interface NativeShortcuts {
  readonly register: (shortcut: {
    readonly id: string;
    readonly keys: string;
    readonly allowInTextInput: boolean;
  }) => void;
  readonly unregister: (id: string) => void;
  readonly addHandler: (id: string, handler: () => void) => () => void;
}

export const isMac = Platform.OS === "macos";

const EDIT_KEYS = [
  { keys: "mod+a", key: "a", shiftKey: false },
  { keys: "mod+c", key: "c", shiftKey: false },
  { keys: "mod+x", key: "x", shiftKey: false },
  { keys: "mod+v", key: "v", shiftKey: false },
  { keys: "mod+z", key: "z", shiftKey: false },
  { keys: "mod+shift+z", key: "z", shiftKey: true },
];

/** Has the keys of a usual Edit menu, which no view hears of otherwise, for as long as it is on. */
export function useEditKeys(
  shortcuts: NativeShortcuts | undefined,
  pressed: (key: DesktopKey) => void,
) {
  const [isOn, setOn] = useState(false);
  const owner = useId();
  const tell = useEffectEvent(pressed);
  useEffect(() => {
    if (!isOn || shortcuts === undefined) {
      return undefined;
    }
    const ends = EDIT_KEYS.map(({ keys, key, shiftKey }) => {
      const id = `aperture.${owner}.${keys}`;
      const code = `Key${key.toUpperCase()}`;
      const removeHandler = shortcuts.addHandler(id, () =>
        tell({ key, code, shiftKey, altKey: false, ctrlKey: !isMac, metaKey: isMac }),
      );
      shortcuts.register({ id, keys, allowInTextInput: true });
      return () => {
        removeHandler();
        shortcuts.unregister(id);
      };
    });
    return () => {
      for (const end of ends) {
        end();
      }
    };
  }, [isOn, owner, shortcuts]);
  return setOn;
}
