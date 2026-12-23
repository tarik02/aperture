import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

const TAKES_MS = 200;

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * What unfolds below a line and folds away again. It has its own height only while it
 * moves, and the height of what is in it otherwise: one inside another is followed as it
 * moves, at once, where a height that moved towards it would run after it.
 *
 * With `grows`, what comes into it later, as an answer that is waited for, is made room for
 * as smoothly. That is for one with no other inside.
 */
export function Unfolding({
  open,
  grows = false,
  children,
}: {
  open: boolean;
  grows?: boolean;
  children: ReactNode;
}) {
  // Folded it has nothing in it, once it is out of sight.
  const [there, setThere] = useState(open);
  if (open && !there) {
    setThere(true);
  }
  const box = useRef<HTMLDivElement>(null);
  const moving = useRef<Animation>(undefined);
  // What is there from the start is there at once.
  const shown = useRef(open);

  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || shown.current === open) {
      return;
    }
    shown.current = open;
    const from = moving.current !== undefined || !open ? element.offsetHeight : 0;
    moving.current?.cancel();
    const move = element.animate(
      { height: [`${from}px`, open ? `${element.scrollHeight}px` : "0px"] },
      { duration: still() ? 0 : TAKES_MS, easing: "ease-out", fill: open ? "none" : "forwards" },
    );
    moving.current = move;
    move.onfinish = () => {
      moving.current = undefined;
      if (!open) {
        setThere(false);
      }
    };
  }, [open, there]);

  useEffect(() => {
    const element = box.current;
    const content = element?.firstElementChild;
    if (!grows || !there || element === null || !(content instanceof HTMLElement)) {
      return undefined;
    }
    let before = content.offsetHeight;
    const sizes = new ResizeObserver(() => {
      const now = content.offsetHeight;
      if (now === before || !shown.current) {
        return;
      }
      const from = moving.current === undefined ? before : element.offsetHeight;
      before = now;
      moving.current?.cancel();
      const move = element.animate(
        { height: [`${from}px`, `${now}px`] },
        { duration: still() ? 0 : TAKES_MS, easing: "ease-out" },
      );
      moving.current = move;
      move.onfinish = () => {
        moving.current = undefined;
      };
    });
    sizes.observe(content);
    return () => sizes.disconnect();
  }, [grows, there]);

  return there ? (
    <div ref={box} inert={!open} data-console-unfolding className="aperture:overflow-hidden">
      <div className="aperture:flow-root">{children}</div>
    </div>
  ) : null;
}
