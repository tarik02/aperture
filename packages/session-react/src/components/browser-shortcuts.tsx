import type { KeyboardEvent } from "react";
import { useSession } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";

const TAB_KEYS = [
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "Digit5",
  "Digit6",
  "Digit7",
  "Digit8",
  "Digit9",
];

/** Takes the browser's shortcuts before the viewport sends the key to the remote page. */
export function useBrowserShortcuts() {
  const session = useSession();
  const { features } = useWorkbench();

  return (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !(event.target instanceof Element) ||
      !event.currentTarget.contains(event.target) ||
      event.target.closest("[role=menu], [role=dialog], [role=listbox]") !== null
    ) {
      return;
    }
    const { targets, selected, connection, features: access } = session.getSnapshot();
    if (connection.state !== "open") {
      return;
    }

    const { code, altKey, ctrlKey, metaKey, shiftKey } = event;
    const mac = navigator.platform.startsWith("Mac");
    const mod = mac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
    const writesTabs = access.tabs.write;
    const watched = targets.find((target) => target.tab === selected);
    let act: (() => void) | undefined;

    if (features.tabs && ctrlKey && !metaKey && !altKey && code === "Tab" && targets.length > 1) {
      const current = targets.findIndex((target) => target.tab === selected);
      const next =
        current === -1
          ? shiftKey
            ? targets.at(-1)
            : targets[0]
          : targets[(current + (shiftKey ? -1 : 1) + targets.length) % targets.length];
      if (next !== undefined) {
        act = () => session.select(next.tab);
      }
    }

    if (mod && !shiftKey && !altKey) {
      if (features.tabs) {
        const number = TAB_KEYS.indexOf(code);
        const target = number === 8 ? targets.at(-1) : targets[number];
        if (number >= 0 && target !== undefined) {
          act = () => session.select(target.tab);
        }
        if (writesTabs && code === "KeyT") {
          act = () => session.newTab();
        }
        if (writesTabs && code === "KeyW" && selected !== undefined) {
          act = () => session.closeTab(selected);
        }
      }
      if (features.addressBar && writesTabs && code === "KeyL") {
        const address = event.currentTarget.querySelector<HTMLInputElement>(
          "input[data-workbench-address]:enabled",
        );
        if (address !== null) {
          act = () => {
            address.focus();
            address.select();
          };
        }
      }
    }

    if (features.navigation && writesTabs && watched !== undefined && !shiftKey) {
      const history = mac ? mod && !altKey : altKey && !ctrlKey && !metaKey;
      const back = mac ? "BracketLeft" : "ArrowLeft";
      const forward = mac ? "BracketRight" : "ArrowRight";
      if (
        (mod && !altKey && code === "KeyR") ||
        (!altKey && !ctrlKey && !metaKey && code === "F5")
      ) {
        act = () => session.go({ along: "reload" });
      }
      if (history && code === back) {
        act = () => {
          if (watched.goesBack) {
            session.go({ along: "back" });
          }
        };
      }
      if (history && code === forward) {
        act = () => {
          if (watched.goesForward) {
            session.go({ along: "forward" });
          }
        };
      }
    }

    if (act !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        act();
      }
    }
  };
}
