import { useLast } from "@aperture-browser/ui/hooks/use-last";
import type { Act } from "../act.ts";
import { useWorkbenchState } from "../workbench.tsx";
import { type Kept, keptOf } from "./use-recordings.ts";

export interface KeptGalleryState {
  readonly isOpen: boolean;
  /** Newest first. */
  readonly kept: readonly Kept[];
  /** The id of what is shown, which stays while the gallery closes. */
  readonly showing: string | undefined;
  /** None once the session has it no more. */
  readonly shown: Kept | undefined;
  readonly newer: Act;
  readonly older: Act;
}

export function useKeptGallery(): KeptGalleryState {
  const { recordings, viewed, view } = useWorkbenchState();
  const kept = keptOf(recordings);
  const showing = useLast(viewed);
  const at = kept.findIndex((one) => one.id === showing);
  const goTo = (next: Kept | undefined): Act =>
    at < 0 || next === undefined ? undefined : () => view(next.id);
  return {
    isOpen: viewed !== undefined,
    kept,
    showing,
    shown: kept[at],
    newer: goTo(kept[at - 1]),
    older: goTo(kept[at + 1]),
  };
}
