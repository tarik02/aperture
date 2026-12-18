import type { LucideIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

/** Something the command palette offers to do: on the page that offers it, or anywhere. */
export interface PaletteCommand {
  readonly key: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly onSelect: () => void;
  /** Other words it is found by. */
  readonly keywords?: ReadonlyArray<string>;
  readonly disabled?: boolean;
}

/** What a page offers, under the heading it is shown with. */
export interface PageCommands {
  readonly heading: string;
  readonly commands: ReadonlyArray<PaletteCommand>;
}

const listeners = new Set<() => void>();
const offered = new Map<symbol, PageCommands>();
let shown: ReadonlyArray<PageCommands> = [];

const changed = () => {
  shown = [...offered.values()];
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * Offers what the page that calls it does in the command palette, while it is shown. The
 * commands are taken again whenever they are another list.
 */
export function useOfferCommands(heading: string, commands: ReadonlyArray<PaletteCommand>) {
  useEffect(() => {
    const key = Symbol(heading);
    offered.set(key, { heading, commands });
    changed();
    return () => {
      offered.delete(key);
      changed();
    };
  }, [heading, commands]);
}

/** What the pages shown now offer, the first offered first. */
export const usePageCommands = () => useSyncExternalStore(subscribe, () => shown);
