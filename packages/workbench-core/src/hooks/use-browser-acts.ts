import type { Act } from "../act.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbenchState } from "../workbench.tsx";

/** How many tabs have a shortcut of their own; the last of them is for the last tab. */
const NUMBERED = 9;

/** What a browser's shortcuts do, whichever keys they are. */
export interface BrowserActs {
  readonly newTab: Act;
  readonly closeTab: Act;
  readonly nextTab: Act;
  readonly previousTab: Act;
  /** Goes to a tab by its place in the strip. */
  readonly numberedTabs: readonly Act[];
  readonly reload: Act;
  readonly back: Act;
  readonly forward: Act;
  readonly toggleDevtools: Act;
}

export function useBrowserActs(): BrowserActs {
  const session = useSession();
  const { features, devtools, setDevtools } = useWorkbenchState();
  const { targets, selected, connection, features: access } = useSessionSnapshot();
  const open = connection.state === "open";
  const tabs = open && features.tabs;
  const writes = open && access.tabs.write;
  const current = targets.findIndex((target) => target.tab === selected);
  const watched = targets[current];
  const navigates = features.navigation && writes && watched !== undefined;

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

  return {
    newTab: tabs && writes ? () => session.newTab() : undefined,
    closeTab:
      tabs && writes && selected !== undefined ? () => session.closeTab(selected) : undefined,
    nextTab: tabs && targets.length > 1 ? () => chooseTab(1) : undefined,
    previousTab: tabs && targets.length > 1 ? () => chooseTab(-1) : undefined,
    numberedTabs: Array.from({ length: NUMBERED }, (_, at) => {
      const target = at === NUMBERED - 1 ? targets.at(-1) : targets[at];
      return tabs && target !== undefined ? () => session.select(target.tab) : undefined;
    }),
    reload: navigates ? () => session.go({ along: "reload" }) : undefined,
    // The keys are the workbench's also where there is nowhere to go.
    back: navigates
      ? () => {
          if (watched.goesBack) {
            session.go({ along: "back" });
          }
        }
      : undefined,
    forward: navigates
      ? () => {
          if (watched.goesForward) {
            session.go({ along: "forward" });
          }
        }
      : undefined,
    toggleDevtools:
      open && features.devtools
        ? () => setDevtools({ ...devtools, open: !devtools.open })
        : undefined,
  };
}
