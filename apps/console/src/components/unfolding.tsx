import { type ReactNode, useCallback, useEffect, useState } from "react";

const TAKES_MS = 200;

/**
 * What unfolds below a line and folds away again. Its height follows what is in it, so that
 * what comes a moment later, as an answer that is waited for, moves what is below as
 * smoothly. What is there from the start is there at once.
 */
export function Unfolding({ open, children }: { open: boolean; children: ReactNode }) {
  // Folded it has nothing in it, once it is out of sight.
  const [there, setThere] = useState(open);
  const [height, setHeight] = useState<number | undefined>(open ? undefined : 0);
  if (open && !there) {
    setThere(true);
  }
  useEffect(() => {
    if (open) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setThere(false);
      setHeight(0);
    }, TAKES_MS);
    return () => clearTimeout(timer);
  }, [open]);

  const measured = useCallback((content: HTMLElement | null) => {
    if (content === null) {
      return undefined;
    }
    const sizes = new ResizeObserver(() => setHeight(content.offsetHeight));
    sizes.observe(content);
    return () => sizes.disconnect();
  }, []);

  return there ? (
    <div
      inert={!open}
      className="aperture:overflow-hidden aperture:transition-[height] aperture:ease-out aperture:motion-reduce:transition-none"
      style={{ height: open ? height : 0, transitionDuration: `${TAKES_MS}ms` }}
    >
      <div ref={measured} className="aperture:flow-root">
        {children}
      </div>
    </div>
  ) : null;
}
