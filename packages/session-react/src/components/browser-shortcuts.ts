import { useEffectEvent, useLayoutEffect, useRef } from "react";
import {
  detectPlatform,
  useHotkeys,
  type HotkeyChord,
  type UseHotkeyDefinition,
} from "@tanstack/react-hotkeys";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";

const TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Takes the browser's shortcuts before the viewport sends the key to the remote page. */
export function useBrowserShortcuts() {
  const frame = useRef<HTMLDivElement>(null);
  const session = useSession();
  const { features, devtools, setDevtools, addressRef } = useWorkbench();
  const { targets, selected, connection, phone, features: access } = useSessionSnapshot();
  const open = connection.state === "open";
  const mac = detectPlatform() === "mac";
  const tabs = open && features.tabs;
  const writes = open && access.tabs.write;
  const current = targets.findIndex((target) => target.tab === selected);
  const watched = targets[current];
  const navigates = features.navigation && writes && watched !== undefined;
  const reload = navigates && (() => session.go({ along: "reload" }));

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

  const chooseTab = (direction: 1 | -1) => {
    const next =
      current === -1
        ? direction === 1
          ? targets[0]
          : targets.at(-1)
        : targets[(current + direction + targets.length) % targets.length];
    if (next !== undefined) {
      session.select(next.tab);
    }
  };

  useHotkeys(
    [
      shortcut("Mod+[KeyT]", tabs && writes && (() => session.newTab())),
      shortcut(
        "Mod+[KeyW]",
        tabs && writes && selected !== undefined && (() => session.closeTab(selected)),
      ),
      shortcut("Control+Tab", tabs && targets.length > 1 && (() => chooseTab(1))),
      shortcut("Control+Shift+Tab", tabs && targets.length > 1 && (() => chooseTab(-1))),
      ...TAB_NUMBERS.map((number) => {
        const target = number === 9 ? targets.at(-1) : targets[number - 1];
        return shortcut(
          `Mod+[Digit${number}]`,
          tabs && target !== undefined && (() => session.select(target.tab)),
        );
      }),
      {
        hotkey: "Mod+[KeyL]",
        options: { enabled: features.addressBar && writes },
        callback: (event) => {
          const address = addressRef.current;
          if (address && !address.disabled) {
            handle(event, () => {
              focusAddress(address);
            });
          }
        },
      },
      shortcut("Mod+[KeyR]", reload),
      shortcut("F5", reload),
      shortcut(
        "F12",
        open && features.devtools && (() => setDevtools({ ...devtools, open: !devtools.open })),
      ),
      shortcut(
        mac ? "Mod+Alt+[KeyI]" : "Control+Shift+[KeyI]",
        open && features.devtools && (() => setDevtools({ ...devtools, open: !devtools.open })),
      ),
      shortcut(
        mac ? "Mod+[BracketLeft]" : "Alt+ArrowLeft",
        navigates &&
          (() => {
            if (watched.goesBack) {
              session.go({ along: "back" });
            }
          }),
      ),
      shortcut(
        mac ? "Mod+[BracketRight]" : "Alt+ArrowRight",
        navigates &&
          (() => {
            if (watched.goesForward) {
              session.go({ along: "forward" });
            }
          }),
      ),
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

function shortcut(hotkey: HotkeyChord, action: (() => void) | false): UseHotkeyDefinition {
  return {
    hotkey,
    options: { enabled: action !== false },
    callback(event) {
      if (action) {
        handle(event, action);
      }
    },
  };
}

function handle(event: KeyboardEvent, action: () => void) {
  if (
    event.isComposing ||
    !(event.target instanceof Element) ||
    (event.target.matches("[data-toolbox-keys]") && event.key !== "F12" && event.code !== "KeyI") ||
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
