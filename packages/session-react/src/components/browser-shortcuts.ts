import { useEffectEvent, useLayoutEffect, useRef } from "react";
import {
  detectPlatform,
  useHotkeys,
  type HotkeyChord,
  type UseHotkeyDefinition,
} from "@tanstack/react-hotkeys";
import {
  type Act,
  useBrowserActs,
  useSession,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import { useWorkbench } from "../workbench/context.tsx";

const TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Takes the browser's shortcuts before the viewport sends the key to the remote page. */
export function useBrowserShortcuts() {
  const frame = useRef<HTMLDivElement>(null);
  const session = useSession();
  const { features, addressRef } = useWorkbench();
  const { targets, selected, connection, phone, features: access } = useSessionSnapshot();
  const acts = useBrowserActs();
  const open = connection.state === "open";
  const mac = detectPlatform() === "mac";
  const watched = targets.find((target) => target.tab === selected);

  const focusAddress = (address: HTMLInputElement) => {
    address.focus({ preventScroll: true });
    address.select();
  };
  const focusSelected = useEffectEvent(() => {
    if (!open || watched === undefined || phone) {
      return;
    }
    const address = features.addressBar ? addressRef.current : null;
    if (address && !address.disabled && ["chrome://newtab/", "about:blank"].includes(watched.url)) {
      focusAddress(address);
    } else {
      session.focus();
    }
  });
  useLayoutEffect(() => {
    focusSelected();
  }, [session, selected]);

  useHotkeys(
    [
      shortcut("Mod+[KeyT]", acts.newTab),
      shortcut("Mod+[KeyW]", acts.closeTab),
      shortcut("Control+Tab", acts.nextTab),
      shortcut("Control+Shift+Tab", acts.previousTab),
      ...TAB_NUMBERS.map((number) =>
        shortcut(`Mod+[Digit${number}]`, acts.numberedTabs[number - 1]),
      ),
      {
        hotkey: "Mod+[KeyL]",
        options: { enabled: features.addressBar && open && access.tabs.write },
        callback: (event) => {
          const address = addressRef.current;
          if (address && !address.disabled) {
            handle(event, () => {
              focusAddress(address);
            });
          }
        },
      },
      shortcut("Mod+[KeyR]", acts.reload),
      shortcut("F5", acts.reload),
      shortcut("F12", acts.toggleDevtools),
      shortcut(mac ? "Mod+Alt+[KeyI]" : "Control+Shift+[KeyI]", acts.toggleDevtools),
      shortcut(mac ? "Mod+[BracketLeft]" : "Alt+ArrowLeft", acts.back),
      shortcut(mac ? "Mod+[BracketRight]" : "Alt+ArrowRight", acts.forward),
    ],
    {
      target: frame,
      capture: true,
      // Session input arrives through a textarea. Menus and dialogs keep their own keys.
      ignoreInputs: false,
      ignoreDefaultPrevented: true,
      preventDefault: false,
      stopPropagation: false,
    },
  );

  return frame;
}

function shortcut(hotkey: HotkeyChord, act: Act): UseHotkeyDefinition {
  return {
    hotkey,
    options: { enabled: act !== undefined },
    callback(event) {
      if (act !== undefined) {
        handle(event, act);
      }
    },
  };
}

function handle(event: KeyboardEvent, action: () => void) {
  if (
    event.isComposing ||
    !(event.target instanceof Element) ||
    event.target.closest("[role=menu], [role=dialog], [role=listbox]") !== null
  ) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) {
    action();
  }
}
