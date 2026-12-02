import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

const EASING = "cubic-bezier(0.2, 0, 0, 1)";
const MOVE_MS = 160;
const GRID_MOVE_MS = 180;
const MOUSE_THRESHOLD_PX = 5;
const HOLD_SLOP_PX = 8;
const TOUCH_HOLD_MS = 250;
const GRID_HOLD_MS = 280;
const AUTOSCROLL_MAX_PX = 12;

interface DragSessionOptions {
  readonly event: ReactPointerEvent<HTMLElement>;
  readonly container: HTMLElement;
  readonly axis: "x" | "y";
  readonly edgePx: number;
  /** How long to hold before activating; `0` activates after `MOUSE_THRESHOLD_PX` movement. */
  readonly holdMs: number;
  readonly stopTouchPropagation?: boolean;
  readonly onActivate: (clientX: number, clientY: number) => boolean;
  readonly onMove: (clientX: number, clientY: number) => void;
  readonly onEnd: (committed: boolean) => void;
}

/**
 * Shared pointer-drag session controller: handles threshold or hold activation, pointer
 * capture, touch scroll suppression, Escape/blur cancel, edge auto-scroll, and cleanup.
 */
function beginPointerDrag(options: DragSessionOptions): () => void {
  const { event, container, axis, edgePx, holdMs, stopTouchPropagation = false } = options;
  const element = event.currentTarget;
  const pointerId = event.pointerId;
  const startX = event.clientX;
  const startY = event.clientY;
  let latestX = startX;
  let latestY = startY;
  let active = false;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let autoScrollFrame = 0;

  const onTouchMove = (touch: TouchEvent) => {
    if (!active) {
      return;
    }
    touch.preventDefault();
    if (stopTouchPropagation) {
      touch.stopPropagation();
    }
  };

  const tickAutoScroll = () => {
    if (!active) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const pointer = axis === "x" ? latestX : latestY;
    const startEdge = axis === "x" ? rect.left : rect.top;
    const endEdge = axis === "x" ? rect.right : rect.bottom;
    let delta = 0;
    if (pointer < startEdge + edgePx) {
      delta = -Math.ceil(Math.min(1, (startEdge + edgePx - pointer) / edgePx) * AUTOSCROLL_MAX_PX);
    } else if (pointer > endEdge - edgePx) {
      delta = Math.ceil(Math.min(1, (pointer - (endEdge - edgePx)) / edgePx) * AUTOSCROLL_MAX_PX);
    }
    if (delta !== 0) {
      if (axis === "x") {
        const max = Math.max(0, container.scrollWidth - container.clientWidth);
        const next = Math.min(max, Math.max(0, container.scrollLeft + delta));
        if (next !== container.scrollLeft) {
          container.scrollLeft = next;
          options.onMove(latestX, latestY);
        }
      } else {
        const max = Math.max(0, container.scrollHeight - container.clientHeight);
        const next = Math.min(max, Math.max(0, container.scrollTop + delta));
        if (next !== container.scrollTop) {
          container.scrollTop = next;
          options.onMove(latestX, latestY);
        }
      }
    }
    autoScrollFrame = requestAnimationFrame(tickAutoScroll);
  };

  const cleanup = () => {
    if (holdTimer !== undefined) {
      clearTimeout(holdTimer);
      holdTimer = undefined;
    }
    if (autoScrollFrame !== 0) {
      cancelAnimationFrame(autoScrollFrame);
      autoScrollFrame = 0;
    }
    window.removeEventListener("touchmove", onTouchMove, true);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", onCancel);
    try {
      if (element.hasPointerCapture(pointerId)) {
        element.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore already-released capture.
    }
    active = false;
  };

  const finish = (committed: boolean) => {
    const wasActive = active;
    if (wasActive) {
      options.onEnd(committed);
    }
    cleanup();
  };

  const activate = () => {
    if (active) {
      return;
    }
    if (!options.onActivate(latestX, latestY)) {
      cleanup();
      return;
    }
    active = true;
    window.addEventListener("touchmove", onTouchMove, { passive: false, capture: true });
    try {
      element.setPointerCapture(pointerId);
    } catch {
      // Synthetic pointer events in tests may not hold a live capture id.
    }
    options.onMove(latestX, latestY);
    autoScrollFrame = requestAnimationFrame(tickAutoScroll);
  };

  const onPointerMove = (move: PointerEvent) => {
    if (move.pointerId !== pointerId) {
      return;
    }
    latestX = move.clientX;
    latestY = move.clientY;
    if (!active) {
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      if (holdMs > 0) {
        if (Math.hypot(dx, dy) > HOLD_SLOP_PX) {
          cleanup();
        }
        return;
      }
      if (Math.abs(axis === "x" ? dx : dy) < MOUSE_THRESHOLD_PX) {
        return;
      }
      activate();
      return;
    }
    move.preventDefault();
    options.onMove(latestX, latestY);
  };

  const onPointerUp = (up: PointerEvent) => {
    if (up.pointerId === pointerId) {
      finish(true);
    }
  };

  const onCancel = () => finish(false);

  const onKeyDown = (key: KeyboardEvent) => {
    if (key.key === "Escape" && active) {
      key.preventDefault();
      finish(false);
    }
  };

  window.addEventListener("pointermove", onPointerMove, { passive: false });
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", onCancel);

  if (holdMs > 0) {
    holdTimer = setTimeout(activate, holdMs);
  }

  return cleanup;
}

/** Suppresses the synthetic click emitted right after a completed pointer drag. */
function useSuppressClick() {
  const suppressed = useRef(false);
  const suppress = useCallback(() => {
    suppressed.current = true;
    requestAnimationFrame(() => {
      suppressed.current = false;
    });
  }, []);
  const onClickCapture = useCallback((event: ReactMouseEvent) => {
    if (suppressed.current) {
      suppressed.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);
  return { suppress, onClickCapture };
}

export interface StripDragState<Id> {
  readonly id: Id;
  readonly from: number;
  readonly over: number;
  readonly offset: number;
  readonly shift: number;
}

interface StripSlot<Id> {
  readonly id: Id;
  readonly left: number;
  readonly width: number;
  readonly center: number;
}

/**
 * 1D horizontal drag-to-reorder for strips (such as browser tab bars): drags 1:1 along X
 * while siblings displace smoothly, auto-scrolls near viewport edges, and glides cleanly
 * into the target slot on drop.
 */
export function useStripReorder<Id extends number | string>({
  viewportRef,
  ids,
  enabled,
  itemSelector,
  readId,
  ignoreSelector,
  onDragStart,
  onReorder,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  ids: readonly Id[];
  enabled: boolean;
  itemSelector: string;
  readId: (element: HTMLElement) => Id | undefined;
  ignoreSelector?: string;
  onDragStart?: () => void;
  onReorder: (id: Id, before: Id | undefined) => void;
}) {
  const [drag, setDrag] = useState<StripDragState<Id> | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const landingRef = useRef<{ id: Id; left: number } | null>(null);
  const { suppress, onClickCapture } = useSuppressClick();

  const notifyStart = useEffectEvent(() => onDragStart?.());
  const commitReorder = useEffectEvent(onReorder);
  const parseId = useEffectEvent(readId);

  const idsKey = ids.join(",");

  // Cancel any in-flight drag if the item list changes underneath it.
  useEffect(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    setDrag(null);
  }, [idsKey, enabled]);

  useEffect(() => () => cleanupRef.current?.(), []);

  // Glide the released item smoothly into its settled slot.
  useLayoutEffect(() => {
    if (drag !== null) {
      return;
    }
    const landing = landingRef.current;
    const viewport = viewportRef.current;
    if (landing === null || viewport === null) {
      return;
    }
    landingRef.current = null;
    const node = [...viewport.querySelectorAll<HTMLElement>(itemSelector)].find(
      (one) => parseId(one) === landing.id,
    );
    if (node === undefined) {
      return;
    }
    const deltaX = landing.left - node.getBoundingClientRect().left;
    if (Math.abs(deltaX) < 0.5) {
      return;
    }
    node.animate(
      [
        { transform: `translate3d(${deltaX}px, 0, 0)`, zIndex: "20" },
        { transform: "translate3d(0, 0, 0)", zIndex: "20" },
      ],
      { duration: MOVE_MS, easing: EASING },
    );
  }, [drag, idsKey, itemSelector, viewportRef]);

  const startFromPointer = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: Id) => {
      if (!enabled || event.button !== 0) {
        return;
      }
      if (
        ignoreSelector !== undefined &&
        event.target instanceof Element &&
        event.target.closest(ignoreSelector) !== null
      ) {
        return;
      }
      const viewport = viewportRef.current;
      const element = event.currentTarget;
      if (viewport === null) {
        return;
      }

      cleanupRef.current?.();

      const isTouch = event.pointerType === "touch";
      let slots: StripSlot<Id>[] = [];
      let from = -1;
      let shift = 0;
      let minOffset = 0;
      let maxOffset = 0;
      let anchorX = event.clientX;
      let startScrollLeft = viewport.scrollLeft;
      let currentOver = -1;

      const cancel = beginPointerDrag({
        event,
        container: viewport,
        axis: "x",
        edgePx: 36,
        holdMs: isTouch ? TOUCH_HOLD_MS : 0,
        onActivate: (clientX) => {
          const viewRect = viewport.getBoundingClientRect();
          slots = [...viewport.querySelectorAll<HTMLElement>(itemSelector)]
            .map((node) => {
              const nodeId = parseId(node);
              if (nodeId === undefined) {
                return undefined;
              }
              const rect = node.getBoundingClientRect();
              const left = rect.left - viewRect.left + viewport.scrollLeft;
              return { id: nodeId, left, width: rect.width, center: left + rect.width / 2 };
            })
            .filter((slot): slot is StripSlot<Id> => slot !== undefined);

          from = slots.findIndex((slot) => slot.id === id);
          const dragged = slots[from];
          const first = slots[0];
          const last = slots[slots.length - 1];
          if (
            from < 0 ||
            dragged === undefined ||
            first === undefined ||
            last === undefined ||
            slots.length < 2
          ) {
            return false;
          }
          const second = slots[1];
          const gap =
            second === undefined ? 2 : Math.max(0, second.left - (first.left + first.width));
          shift = dragged.width + gap;
          minOffset = first.left - dragged.left;
          maxOffset = last.left + last.width - (dragged.left + dragged.width);
          anchorX = isTouch ? clientX : event.clientX;
          startScrollLeft = viewport.scrollLeft;
          currentOver = from;
          notifyStart();
          return true;
        },
        onMove: (clientX) => {
          const dragged = slots[from];
          if (dragged === undefined) {
            return;
          }
          const raw = clientX - anchorX + (viewport.scrollLeft - startScrollLeft);
          const offset = Math.min(maxOffset, Math.max(minOffset, raw));
          const dragLeft = dragged.left + offset;
          const dragRight = dragLeft + dragged.width;
          let over = from;
          if (offset > 0) {
            for (let index = from + 1; index < slots.length; index += 1) {
              const slot = slots[index];
              if (slot !== undefined && dragRight > slot.center) {
                over = index;
              }
            }
          } else if (offset < 0) {
            for (let index = from - 1; index >= 0; index -= 1) {
              const slot = slots[index];
              if (slot !== undefined && dragLeft < slot.center) {
                over = index;
              }
            }
          }
          currentOver = over;
          setDrag({ id, from, over, offset, shift });
        },
        onEnd: (committed) => {
          landingRef.current = { id, left: element.getBoundingClientRect().left };
          cleanupRef.current = null;
          setDrag(null);
          if (!committed) {
            return;
          }
          suppress();
          if (currentOver >= 0 && currentOver !== from) {
            const others = slots.filter((_, index) => index !== from);
            commitReorder(id, others[currentOver]?.id);
          }
        },
      });
      cleanupRef.current = cancel;
    },
    [enabled, ignoreSelector, itemSelector, suppress, viewportRef],
  );

  const itemStyle = useCallback(
    (index: number): CSSProperties | undefined => {
      if (drag === null) {
        return undefined;
      }
      if (index === drag.from) {
        return { transform: `translate3d(${drag.offset}px, 0, 0)`, zIndex: 20 };
      }
      let displace = 0;
      if (drag.from < drag.over && index > drag.from && index <= drag.over) {
        displace = -drag.shift;
      } else if (drag.from > drag.over && index >= drag.over && index < drag.from) {
        displace = drag.shift;
      }
      return {
        transform: `translate3d(${displace}px, 0, 0)`,
        transition: `transform ${MOVE_MS}ms ${EASING}`,
      };
    },
    [drag],
  );

  return { drag, startFromPointer, onClickCapture, itemStyle };
}

export interface GridDragState<Id> {
  readonly id: Id;
  readonly order: readonly Id[];
  readonly dx: number;
  readonly dy: number;
}

/**
 * Long-press 2D grid drag-to-reorder with FLIP sibling animation, vertical edge auto-scroll,
 * and smooth drop landing. Leaves quick swipes and scrolls untouched.
 */
export function useGridReorder<Id extends number | string>({
  gridRef,
  ids,
  enabled,
  itemSelector,
  readId,
  ignoreSelector,
  onReorder,
}: {
  gridRef: RefObject<HTMLElement | null>;
  ids: readonly Id[];
  enabled: boolean;
  itemSelector: string;
  readId: (element: HTMLElement) => Id | undefined;
  ignoreSelector?: string;
  onReorder: (id: Id, before: Id | undefined) => void;
}) {
  const [drag, setDrag] = useState<GridDragState<Id> | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const flipRects = useRef<Map<Id, { left: number; top: number }>>(new Map());
  const landingRef = useRef<{ id: Id; left: number; top: number } | null>(null);
  const grabRef = useRef<{
    id: Id;
    grabX: number;
    grabY: number;
    latestX: number;
    latestY: number;
  } | null>(null);
  const { suppress, onClickCapture } = useSuppressClick();

  const commitReorder = useEffectEvent(onReorder);
  const parseId = useEffectEvent(readId);

  const idsKey = ids.join(",");
  useEffect(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    grabRef.current = null;
    flipRects.current.clear();
    setDrag(null);
  }, [idsKey, enabled]);

  useEffect(() => () => cleanupRef.current?.(), []);

  const orderKey = drag?.order.join(",") ?? "";
  const active = drag !== null;

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (grid === null) {
      flipRects.current.clear();
      return;
    }

    const findNode = (targetId: Id) =>
      [...grid.querySelectorAll<HTMLElement>(itemSelector)].find(
        (node) => parseId(node) === targetId,
      );

    if (!active) {
      flipRects.current.clear();
      const landing = landingRef.current;
      if (landing === null) {
        return;
      }
      landingRef.current = null;
      const node = findNode(landing.id);
      if (node === undefined) {
        return;
      }
      const after = node.getBoundingClientRect();
      node.animate(
        [
          {
            transform: `translate3d(${landing.left - after.left}px, ${landing.top - after.top}px, 0) scale(1.04)`,
            zIndex: "30",
          },
          { transform: "translate3d(0, 0, 0) scale(1)", zIndex: "30" },
        ],
        { duration: GRID_MOVE_MS, easing: EASING },
      );
      return;
    }

    const grab = grabRef.current;
    if (grab === null || orderKey === "") {
      flipRects.current.clear();
      return;
    }

    if (flipRects.current.size > 0) {
      for (const node of grid.querySelectorAll<HTMLElement>(itemSelector)) {
        const nodeId = parseId(node);
        if (nodeId === undefined || nodeId === grab.id) {
          continue;
        }
        const before = flipRects.current.get(nodeId);
        if (before === undefined) {
          continue;
        }
        const after = node.getBoundingClientRect();
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
          continue;
        }
        node.animate(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: GRID_MOVE_MS, easing: EASING },
        );
      }
      flipRects.current.clear();
    }

    const card = findNode(grab.id);
    if (card !== undefined) {
      const gridRect = grid.getBoundingClientRect();
      const dx = grab.latestX - gridRect.left + grid.scrollLeft - grab.grabX - card.offsetLeft;
      const dy = grab.latestY - gridRect.top + grid.scrollTop - grab.grabY - card.offsetTop;
      setDrag((current) =>
        current === null || (current.dx === dx && current.dy === dy)
          ? current
          : { ...current, dx, dy },
      );
    }
  }, [active, gridRef, idsKey, itemSelector, orderKey]);

  const startFromPointer = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: Id) => {
      if (!enabled || event.button !== 0) {
        return;
      }
      if (
        ignoreSelector !== undefined &&
        event.target instanceof Element &&
        event.target.closest(ignoreSelector) !== null
      ) {
        return;
      }
      const grid = gridRef.current;
      const element = event.currentTarget;
      if (grid === null) {
        return;
      }

      cleanupRef.current?.();

      const initialOrder = [...ids];
      let currentOrder = [...initialOrder];

      const cancel = beginPointerDrag({
        event,
        container: grid,
        axis: "y",
        edgePx: 48,
        holdMs: GRID_HOLD_MS,
        stopTouchPropagation: true,
        onActivate: (clientX, clientY) => {
          const gridRect = grid.getBoundingClientRect();
          grabRef.current = {
            id,
            grabX: clientX - gridRect.left + grid.scrollLeft - element.offsetLeft,
            grabY: clientY - gridRect.top + grid.scrollTop - element.offsetTop,
            latestX: clientX,
            latestY: clientY,
          };
          if (typeof navigator !== "undefined" && "vibrate" in navigator) {
            navigator.vibrate(10);
          }
          return true;
        },
        onMove: (clientX, clientY) => {
          const grab = grabRef.current;
          if (grab === null) {
            return;
          }
          grab.latestX = clientX;
          grab.latestY = clientY;

          const nodes = [...grid.querySelectorAll<HTMLElement>(itemSelector)];
          const card = nodes.find((node) => parseId(node) === id);
          if (card === undefined) {
            return;
          }
          const gridRect = grid.getBoundingClientRect();
          const left = clientX - gridRect.left + grid.scrollLeft - grab.grabX;
          const top = clientY - gridRect.top + grid.scrollTop - grab.grabY;
          const cx = left + card.offsetWidth / 2;
          const cy = top + card.offsetHeight / 2;

          let overId: Id | undefined;
          for (const node of nodes) {
            const nodeId = parseId(node);
            if (nodeId === undefined || nodeId === id) {
              continue;
            }
            if (
              cx >= node.offsetLeft &&
              cx <= node.offsetLeft + node.offsetWidth &&
              cy >= node.offsetTop &&
              cy <= node.offsetTop + node.offsetHeight
            ) {
              overId = nodeId;
              break;
            }
          }

          if (overId !== undefined) {
            const fromIndex = currentOrder.indexOf(id);
            const toIndex = currentOrder.indexOf(overId);
            if (fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex) {
              const rects = new Map<Id, { left: number; top: number }>();
              for (const node of nodes) {
                const nodeId = parseId(node);
                if (nodeId !== undefined && nodeId !== id) {
                  const rect = node.getBoundingClientRect();
                  rects.set(nodeId, { left: rect.left, top: rect.top });
                }
              }
              flipRects.current = rects;
              const nextOrder = [...currentOrder];
              nextOrder.splice(fromIndex, 1);
              nextOrder.splice(toIndex, 0, id);
              currentOrder = nextOrder;
            }
          }

          setDrag({
            id,
            order: currentOrder,
            dx: left - card.offsetLeft,
            dy: top - card.offsetTop,
          });
        },
        onEnd: (committed) => {
          const card = [...grid.querySelectorAll<HTMLElement>(itemSelector)].find(
            (node) => parseId(node) === id,
          );
          if (card !== undefined) {
            const rect = card.getBoundingClientRect();
            landingRef.current = { id, left: rect.left, top: rect.top };
          }
          cleanupRef.current = null;
          grabRef.current = null;
          flipRects.current.clear();
          setDrag(null);
          if (!committed) {
            return;
          }
          suppress();
          const changed = currentOrder.some((one, index) => one !== initialOrder[index]);
          if (changed) {
            const at = currentOrder.indexOf(id);
            commitReorder(id, at >= 0 ? currentOrder[at + 1] : undefined);
          }
        },
      });
      cleanupRef.current = cancel;
    },
    [enabled, gridRef, ids, ignoreSelector, itemSelector, suppress],
  );

  return { drag, startFromPointer, onClickCapture };
}
