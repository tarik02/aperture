import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface HorizontalOverflow {
  readonly start: boolean;
  readonly end: boolean;
}

/** Tracks whether a horizontal scroll container has clipped content off its start or end edge. */
export function useHorizontalOverflow(
  viewport: HTMLElement | null,
  content: HTMLElement | null,
  key?: unknown,
): HorizontalOverflow {
  const [overflow, setOverflow] = useState<HorizontalOverflow>({ start: false, end: false });

  useLayoutEffect(() => {
    if (viewport === null || content === null) {
      return undefined;
    }

    const measure = () => {
      const maxScroll = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const start = viewport.scrollLeft > 1;
      const end = maxScroll > 1 && viewport.scrollLeft < maxScroll - 1;
      setOverflow((before) =>
        before.start === start && before.end === end ? before : { start, end },
      );
    };

    measure();
    viewport.addEventListener("scroll", measure, { passive: true });
    if (typeof ResizeObserver === "undefined") {
      return () => viewport.removeEventListener("scroll", measure);
    }
    const resized = new ResizeObserver(measure);
    resized.observe(viewport);
    resized.observe(content);
    return () => {
      viewport.removeEventListener("scroll", measure);
      resized.disconnect();
    };
  }, [viewport, content, key]);

  return overflow;
}

/** Converts vertical mouse-wheel scrolling over a horizontal container into horizontal scrolling. */
export function useHorizontalWheel(viewport: HTMLElement | null) {
  useEffect(() => {
    if (viewport === null) {
      return undefined;
    }

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || viewport.scrollWidth <= viewport.clientWidth) {
        return;
      }
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) {
        return;
      }
      const maxScroll = viewport.scrollWidth - viewport.clientWidth;
      const next = Math.min(maxScroll, Math.max(0, viewport.scrollLeft + event.deltaY));
      if (next === viewport.scrollLeft) {
        return;
      }
      event.preventDefault();
      viewport.scrollLeft = next;
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [viewport]);
}

/**
 * Keeps the child matching `selector` visible inside `viewport` horizontally, without
 * scrolling ancestor containers when embedded on another page.
 */
export function useRevealHorizontal(
  viewport: HTMLElement | null,
  selector: string | undefined,
  { padding = 0, paused = false }: { padding?: number; paused?: boolean } = {},
) {
  const revealed = useRef(false);

  useEffect(() => {
    if (paused || viewport === null || selector === undefined) {
      return;
    }
    const child = viewport.querySelector<HTMLElement>(selector);
    if (child === null) {
      return;
    }
    const viewRect = viewport.getBoundingClientRect();
    const childRect = child.getBoundingClientRect();
    const left = childRect.left - viewRect.left + viewport.scrollLeft;
    const right = left + childRect.width;
    const behavior = revealed.current ? "smooth" : "instant";

    if (left < viewport.scrollLeft + padding) {
      viewport.scrollTo({ left: Math.max(0, left - padding), behavior });
    } else if (right > viewport.scrollLeft + viewport.clientWidth - padding) {
      viewport.scrollTo({ left: right - viewport.clientWidth + padding, behavior });
    }
    revealed.current = true;
  }, [viewport, selector, padding, paused]);
}

/** Builds a CSS `mask-image` gradient that softens clipped edges of a horizontal scroller. */
export function horizontalFadeMask(
  { start, end }: HorizontalOverflow,
  fadePx = 20,
): string | undefined {
  if (start && end) {
    return `linear-gradient(to right, transparent, black ${fadePx}px, black calc(100% - ${fadePx}px), transparent)`;
  }
  if (start) {
    return `linear-gradient(to right, transparent, black ${fadePx}px, black)`;
  }
  if (end) {
    return `linear-gradient(to right, black, black calc(100% - ${fadePx}px), transparent)`;
  }
  return undefined;
}
