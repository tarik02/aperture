import { createContext, type Dispatch, type SetStateAction, useSyncExternalStore } from "react";

/** What the sidebar has for the open session's tabs, while it shows them. */
export const SideTabsElement = createContext<HTMLElement | null>(null);

/** Takes that element from the sidebar. */
export const SideTabsInto = createContext<Dispatch<SetStateAction<HTMLElement | null>> | null>(
  null,
);

/** The tab that is watched here, and the session it is of. */
interface WatchedTab {
  readonly sessionId: string;
  readonly tab: number;
}

let watched: WatchedTab | undefined;
const listeners = new Set<() => void>();

/**
 * Notes which tab is watched here, for the sidebar, which stands beside the workbench and
 * not in it, to show it wherever it lists that tab.
 */
export const noteWatched = (next: WatchedTab | undefined) => {
  watched = next;
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useIsWatched = (sessionId: string, tab: number) =>
  useSyncExternalStore(subscribe, () => watched?.sessionId === sessionId && watched.tab === tab);
