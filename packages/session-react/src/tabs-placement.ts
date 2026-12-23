import { useMediaQuery } from "@aperture-browser/ui/hooks/use-media-query";
import { createStoredString } from "@aperture-browser/ui/hooks/use-stored";

const SIDE = "side";
const SIDE_HIDDEN = "side-hidden";
const stored = createStoredString("aperture.workbench.tabs");

/**
 * A window with room for a list beside the picture: a phone has none, however it is held.
 * Told by the window alone, as a page asks it where no session is open too.
 */
const ROOMY = "(min-width: 768px) and (min-height: 500px)";

/** Has this browser show the tabs in a list on the side, or in a strip on top. */
export const setTabsOnSide = (side: boolean) => stored.set(side ? SIDE : undefined);

/** Whether the tabs are listed on the side: as was chosen, in a window with room for that. */
export function useTabsOnSide(): boolean {
  const chosen = stored.use();
  const roomy = useMediaQuery(ROOMY);
  return (chosen === SIDE || chosen === SIDE_HIDDEN) && roomy;
}

/** Has this browser hide the workbench's own list on the side, or show it again. */
export const setSideTabsHidden = (hidden: boolean) => stored.set(hidden ? SIDE_HIDDEN : SIDE);

/** Whether the workbench's own list on the side is hidden. A list the page has is the page's to hide. */
export const useSideTabsHidden = (): boolean => stored.use() === SIDE_HIDDEN;
