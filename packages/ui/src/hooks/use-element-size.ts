import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export interface ElementSize {
  readonly width: number;
  readonly height: number;
}

/** Observes an element's `clientWidth` / `clientHeight` and invokes `onResize` when non-zero size changes. */
export function useElementSize<E extends HTMLElement>(
  ref: RefObject<E | null>,
  onResize?: (size: ElementSize) => void,
): ElementSize {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });
  const resized = useEffectEvent((next: ElementSize) => onResize?.(next));

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return undefined;
    }
    let current: ElementSize = { width: 0, height: 0 };
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      if (current.width === next.width && current.height === next.height) {
        return;
      }
      const hadSize = current.width > 0;
      current = next;
      setSize(next);
      if (hadSize) {
        resized(next);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}

/** Whether `ref`'s element is currently intersecting the viewport. */
export function useInView(ref: RefObject<Element | null>, rootMargin?: string): boolean {
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return undefined;
    }
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => setInView(entries.some((entry) => entry.isIntersecting)),
      rootMargin === undefined ? undefined : { rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, rootMargin]);

  return inView;
}

/**
 * Calls `onOutside` on capture-phase `pointerdown` outside `refs` (or when `inside(event)` is
 * false).
 */
export function useOutsidePress(
  inside: ReadonlyArray<RefObject<Element | null>> | ((event: PointerEvent) => boolean),
  onOutside: (event: PointerEvent) => void,
  enabled = true,
) {
  const latestInside = useRef(inside);
  latestInside.current = inside;
  const handle = useEffectEvent(onOutside);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const pressed = (event: PointerEvent) => {
      const current = latestInside.current;
      if (typeof current === "function") {
        if (!current(event)) {
          handle(event);
        }
        return;
      }
      const path = event.composedPath();
      const inTarget = current.some((ref) => ref.current !== null && path.includes(ref.current));
      if (!inTarget) {
        handle(event);
      }
    };
    document.addEventListener("pointerdown", pressed, true);
    return () => document.removeEventListener("pointerdown", pressed, true);
  }, [enabled]);
}
