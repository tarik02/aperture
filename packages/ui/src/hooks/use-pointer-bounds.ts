import { type RefCallback, type RefObject, useCallback, useLayoutEffect, useRef } from "react";

/** What is done as a pointer comes onto an element, and as it goes off it. */
export interface PointerBounds {
  readonly enter?: (event: PointerEvent) => void;
  readonly leave?: (event: PointerEvent) => void;
}

/**
 * A ref that tells as a pointer comes onto the element it is given to and goes off it, as
 * the browser tells: given to many elements, it tells of each by itself. The element is
 * kept in `ref` too, where it is wanted besides.
 *
 * React's `onPointerEnter` and `onPointerLeave` are made of `over` and `out`, and an `over`
 * from an element of React's own is dropped for the `out` that goes with it. On a page the
 * pointer has not moved on since it was drawn, Chrome sends that `over` and no `out`: the
 * element is never entered.
 */
export function usePointerBounds<E extends Element>(
  bounds: PointerBounds,
  ref?: RefObject<E | null>,
): RefCallback<E> {
  const latest = useRef(bounds);
  useLayoutEffect(() => {
    latest.current = bounds;
  });
  return useCallback(
    (element: E) => {
      const enter = (event: PointerEvent) => latest.current.enter?.(event);
      const leave = (event: PointerEvent) => latest.current.leave?.(event);
      element.addEventListener("pointerenter", enter as EventListener);
      element.addEventListener("pointerleave", leave as EventListener);
      if (ref !== undefined) {
        ref.current = element;
      }
      return () => {
        element.removeEventListener("pointerenter", enter as EventListener);
        element.removeEventListener("pointerleave", leave as EventListener);
        if (ref !== undefined && ref.current === element) {
          ref.current = null;
        }
      };
    },
    [ref],
  );
}
