import { useStream } from "@aperture-browser/ui/hooks/use-effect";
import { useCallback, useRef, useState } from "react";
import { useSession, useWatchedTarget } from "../session.tsx";

/** How far down the page a finger moves it before the bar goes, and how far up before it is back. */
const HIDES_AFTER = 48;
const SHOWS_AFTER = 24;
/** How long a finger rests before what it moved the page by counts anew. */
const DRAG_RESTS_MS = 400;

/** The page a tab shows, as far as another one brings the bar back: not what it scrolled to. */
const pageOf = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
};

/**
 * Where the bar is: `shown`; `away`, with a small mark standing for it at the picture's
 * foot; or `gone`, with nothing of it over the page at all.
 */
export type BarPlace = "shown" | "away" | "gone";

/**
 * Where the bar is, and the means to put it elsewhere.
 *
 * It goes when a finger moves the page down, and is back when one moves it up, however
 * little the page had left to go: it is the finger that is followed, not the page, so a
 * page that scrolls nowhere brings it back as well. Another page and another tab bring it
 * back, and it is shown for as long as `stays` holds.
 */
export function useBarPlace(stays: boolean) {
  const session = useSession();
  const watched = useWatchedTarget();
  const page = watched === undefined ? undefined : `${watched.id} ${pageOf(watched.url)}`;
  const [state, setState] = useState<{ page: string | undefined; stays: boolean; place: BarPlace }>(
    { page, stays, place: "shown" },
  );
  if (state.page !== page || (stays && (!state.stays || state.place !== "shown"))) {
    setState({ page, stays, place: "shown" });
  } else if (state.stays !== stays) {
    setState({ page, stays, place: state.place });
  }

  const staying = useRef(stays);
  staying.current = stays;
  const drag = useRef({ moved: 0, last: 0 });

  useStream(
    () => session.effect.dragged,
    (by) => {
      // Along the page's width is no scrolling of it.
      if (Math.abs(by.y) <= Math.abs(by.x)) {
        return;
      }
      const now = performance.now();
      if (
        now - drag.current.last > DRAG_RESTS_MS ||
        Math.sign(by.y) !== Math.sign(drag.current.moved)
      ) {
        drag.current.moved = 0;
      }
      drag.current.last = now;
      drag.current.moved += by.y;
      if (staying.current) {
        return;
      }
      if (drag.current.moved > HIDES_AFTER) {
        // What was put out of the way altogether stays so.
        setState((before) => (before.place === "shown" ? { ...before, place: "away" } : before));
      } else if (drag.current.moved < -SHOWS_AFTER) {
        setState((before) => (before.place === "shown" ? before : { ...before, place: "shown" }));
      }
    },
    [session],
  );

  const setPlace = useCallback((place: BarPlace) => {
    setState((before) => (before.place === place ? before : { ...before, place }));
  }, []);

  return [stays ? "shown" : state.place, setPlace] as const;
}
