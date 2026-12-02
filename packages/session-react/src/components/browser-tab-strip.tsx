import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { Globe2, Paperclip, Plus, Volume2, VolumeX, X } from "lucide-react";
import type { Member, Presence, Target } from "@aperture-browser/session-client";
import { Button } from "@aperture-browser/ui/components/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@aperture-browser/ui/components/context-menu";
import {
  createHoverCardHandle,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  type HoverCardHandle,
} from "@aperture-browser/ui/components/hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@aperture-browser/ui/components/tooltip";
import { cn } from "@aperture-browser/ui/utils";
import { useInputState, useTabSound } from "../hooks/use-actions.ts";
import { recordingRuns } from "../hooks/use-recordings.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { WorkbenchMenuSlot } from "../workbench/slot.tsx";
import { MemberDot } from "./session-presence.tsx";

const VISIBLE_WATCHERS = 3;

/** Width of the soft edge fade where overflowing tabs clip. */
const FADE_PX = 20;

/** Horizontal pointer movement before a mouse press becomes a tab drag. */
const DRAG_THRESHOLD_PX = 5;

/** How long a finger holds a tab before it picks up to reorder instead of scrolling. */
const TOUCH_HOLD_MS = 250;

/** How far a finger may drift while holding before it counts as scrolling. */
const TOUCH_SLOP_PX = 8;

/** Distance from either viewport edge where dragging a tab auto-scrolls the strip. */
const AUTOSCROLL_EDGE_PX = 36;

/** Fastest edge auto-scroll speed while dragging a tab, in pixels per frame. */
const AUTOSCROLL_MAX_PX = 12;

/** Duration of sibling displacement and drop-landing transforms. */
const DRAG_MOVE_MS = 160;

interface TabDragState {
  readonly tab: number;
  readonly from: number;
  readonly over: number;
  /** Visual horizontal offset of the dragged tab from its starting slot. */
  readonly offset: number;
  /** Distance displaced siblings slide by (dragged width + flex gap). */
  readonly shift: number;
}

interface TabSlot {
  readonly tab: number;
  readonly left: number;
  readonly width: number;
  readonly center: number;
}

interface OverflowState {
  readonly start: boolean;
  readonly end: boolean;
}

function fadeMask({ start, end }: OverflowState): string | undefined {
  if (start && end) {
    return `linear-gradient(to right, transparent, black ${FADE_PX}px, black calc(100% - ${FADE_PX}px), transparent)`;
  }
  if (start) {
    return `linear-gradient(to right, transparent, black ${FADE_PX}px, black)`;
  }
  if (end) {
    return `linear-gradient(to right, black, black calc(100% - ${FADE_PX}px), transparent)`;
  }
  return undefined;
}

/** Tracks whether the tab viewport has clipped tabs off its start or end edge. */
function useStripOverflow(
  viewportRef: RefObject<HTMLDivElement | null>,
  tabsRef: RefObject<HTMLDivElement | null>,
  count: number,
): OverflowState {
  const [overflow, setOverflow] = useState<OverflowState>({ start: false, end: false });

  useEffect(() => {
    const viewport = viewportRef.current;
    const tabs = tabsRef.current;
    if (viewport === null || tabs === null) {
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
    const resized = new ResizeObserver(measure);
    resized.observe(viewport);
    resized.observe(tabs);
    return () => {
      viewport.removeEventListener("scroll", measure);
      resized.disconnect();
    };
  }, [viewportRef, tabsRef, count]);

  return overflow;
}

/** Converts vertical mouse-wheel scrolling over the tab strip into horizontal scrolling. */
function useHorizontalWheel(viewport: HTMLDivElement | null) {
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
 * Keeps the selected tab in view within the strip's own viewport, without scrolling
 * ancestor containers when the workbench is embedded on another page.
 */
function useRevealSelected(
  viewportRef: RefObject<HTMLDivElement | null>,
  selected: number | undefined,
  dragging: boolean,
) {
  const revealed = useRef(false);

  useEffect(() => {
    if (dragging) {
      return;
    }
    const viewport = viewportRef.current;
    if (viewport === null || selected === undefined) {
      return;
    }
    const tab = viewport.querySelector<HTMLElement>(`[data-browser-tab][data-tab="${selected}"]`);
    if (tab === null) {
      return;
    }
    const viewRect = viewport.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    const left = tabRect.left - viewRect.left + viewport.scrollLeft;
    const right = left + tabRect.width;
    const behavior = revealed.current ? "smooth" : "instant";

    if (left < viewport.scrollLeft + FADE_PX) {
      viewport.scrollTo({ left: Math.max(0, left - FADE_PX), behavior });
    } else if (right > viewport.scrollLeft + viewport.clientWidth - FADE_PX) {
      viewport.scrollTo({ left: right - viewport.clientWidth + FADE_PX, behavior });
    }
    revealed.current = true;
  }, [viewportRef, selected, dragging]);
}

/**
 * 1D horizontal drag-to-reorder along the tab strip: the dragged tab tracks the pointer
 * 1:1 while siblings glide smoothly out of its way, and the strip auto-scrolls near edges.
 */
function useTabDrag({
  viewportRef,
  targets,
  enabled,
  onDragStart,
  onReorder,
}: {
  viewportRef: RefObject<HTMLDivElement | null>;
  targets: readonly Target[];
  enabled: boolean;
  onDragStart: () => void;
  onReorder: (tab: number, before: number | undefined) => void;
}) {
  const [drag, setDrag] = useState<TabDragState | null>(null);
  const suppressClick = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const landingRef = useRef<{ tab: number; left: number } | null>(null);

  const notifyStart = useEffectEvent(onDragStart);
  const commitReorder = useEffectEvent(onReorder);

  const targetsKey = targets.map((target) => target.tab).join(",");

  // Cancel any in-flight drag if the tab list changes underneath it (e.g. a tab closes).
  useEffect(() => {
    cleanupRef.current?.();
  }, [targetsKey, enabled]);

  useEffect(() => () => cleanupRef.current?.(), []);

  // Glide the dropped tab smoothly from its release position into its settled slot.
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
    const node = viewport.querySelector<HTMLElement>(
      `[data-browser-tab][data-tab="${landing.tab}"]`,
    );
    if (node === null) {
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
      { duration: DRAG_MOVE_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }, [drag, targetsKey, viewportRef]);

  const startFromPointer = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, tab: number) => {
      if (!enabled || event.button !== 0) {
        return;
      }
      // Buttons inside the tab (close, sound) keep their own presses.
      if (
        event.target instanceof Element &&
        event.target.closest('[data-slot="button"]') !== null
      ) {
        return;
      }

      const viewport = viewportRef.current;
      const element = event.currentTarget;
      if (viewport === null) {
        return;
      }

      cleanupRef.current?.();

      const pointerId = event.pointerId;
      const isTouch = event.pointerType === "touch";
      const startX = event.clientX;
      const startY = event.clientY;
      let latestX = startX;
      let active = false;
      let holdTimer: ReturnType<typeof setTimeout> | undefined;
      let autoScrollFrame = 0;

      let slots: TabSlot[] = [];
      let from = -1;
      let shift = 0;
      let minOffset = 0;
      let maxOffset = 0;
      let anchorX = startX;
      let startScrollLeft = viewport.scrollLeft;
      let currentOver = -1;

      const compute = () => {
        if (!active || from < 0) {
          return;
        }
        const raw = latestX - anchorX + (viewport.scrollLeft - startScrollLeft);
        const offset = Math.min(maxOffset, Math.max(minOffset, raw));
        const draggedSlot = slots[from];
        if (draggedSlot === undefined) {
          return;
        }
        const dragLeft = draggedSlot.left + offset;
        const dragRight = dragLeft + draggedSlot.width;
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
        setDrag({ tab, from, over, offset, shift });
      };

      const tickAutoScroll = () => {
        if (!active) {
          return;
        }
        const viewRect = viewport.getBoundingClientRect();
        let delta = 0;
        if (latestX < viewRect.left + AUTOSCROLL_EDGE_PX) {
          const ratio = Math.min(
            1,
            (viewRect.left + AUTOSCROLL_EDGE_PX - latestX) / AUTOSCROLL_EDGE_PX,
          );
          delta = -Math.ceil(ratio * AUTOSCROLL_MAX_PX);
        } else if (latestX > viewRect.right - AUTOSCROLL_EDGE_PX) {
          const ratio = Math.min(
            1,
            (latestX - (viewRect.right - AUTOSCROLL_EDGE_PX)) / AUTOSCROLL_EDGE_PX,
          );
          delta = Math.ceil(ratio * AUTOSCROLL_MAX_PX);
        }
        if (delta !== 0) {
          const maxScroll = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
          const next = Math.min(maxScroll, Math.max(0, viewport.scrollLeft + delta));
          if (next !== viewport.scrollLeft) {
            viewport.scrollLeft = next;
            compute();
          }
        }
        autoScrollFrame = requestAnimationFrame(tickAutoScroll);
      };

      const onTouchMove = (touch: TouchEvent) => {
        if (!active) {
          return;
        }
        touch.preventDefault();
      };

      const activate = () => {
        if (active) {
          return;
        }
        const viewRect = viewport.getBoundingClientRect();
        const nodes = [...viewport.querySelectorAll<HTMLElement>("[data-browser-tab]")];
        slots = nodes
          .map((node) => {
            const id = Number(node.dataset.tab);
            const rect = node.getBoundingClientRect();
            const left = rect.left - viewRect.left + viewport.scrollLeft;
            return { tab: id, left, width: rect.width, center: left + rect.width / 2 };
          })
          .filter((slot) => Number.isFinite(slot.tab));

        from = slots.findIndex((slot) => slot.tab === tab);
        const draggedSlot = slots[from];
        const firstSlot = slots[0];
        const lastSlot = slots[slots.length - 1];
        if (
          from < 0 ||
          draggedSlot === undefined ||
          firstSlot === undefined ||
          lastSlot === undefined ||
          slots.length < 2
        ) {
          cleanup();
          return;
        }

        const secondSlot = slots[1];
        const gap =
          secondSlot === undefined
            ? 2
            : Math.max(0, secondSlot.left - (firstSlot.left + firstSlot.width));
        shift = draggedSlot.width + gap;
        minOffset = firstSlot.left - draggedSlot.left;
        maxOffset = lastSlot.left + lastSlot.width - (draggedSlot.left + draggedSlot.width);
        anchorX = isTouch ? latestX : startX;
        startScrollLeft = viewport.scrollLeft;
        currentOver = from;
        active = true;
        window.addEventListener("touchmove", onTouchMove, { passive: false, capture: true });

        notifyStart();
        try {
          element.setPointerCapture(pointerId);
        } catch {
          // Synthetic pointer events in tests may not hold a live capture id.
        }
        compute();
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
        setDrag(null);
        if (cleanupRef.current === cleanup) {
          cleanupRef.current = null;
        }
      };

      const onPointerMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) {
          return;
        }
        latestX = move.clientX;
        if (!active) {
          const dx = move.clientX - startX;
          const dy = move.clientY - startY;
          if (isTouch) {
            if (Math.hypot(dx, dy) > TOUCH_SLOP_PX) {
              cleanup();
            }
            return;
          }
          if (Math.abs(dx) < DRAG_THRESHOLD_PX) {
            return;
          }
          activate();
          return;
        }
        move.preventDefault();
        compute();
      };

      const rememberLanding = () => {
        if (!active) {
          return;
        }
        landingRef.current = { tab, left: element.getBoundingClientRect().left };
      };

      const onPointerUp = (up: PointerEvent) => {
        if (up.pointerId !== pointerId) {
          return;
        }
        const wasActive = active;
        const dropFrom = from;
        const dropOver = currentOver;
        const dropSlots = slots;
        rememberLanding();
        cleanup();
        if (!wasActive) {
          return;
        }
        // Prevent the browser's click right after pointerup from selecting the dragged tab.
        suppressClick.current = true;
        requestAnimationFrame(() => {
          suppressClick.current = false;
        });
        if (dropOver >= 0 && dropOver !== dropFrom) {
          const others = dropSlots.filter((_, index) => index !== dropFrom);
          const before = others[dropOver]?.tab;
          commitReorder(tab, before);
        }
      };

      const onCancel = () => {
        rememberLanding();
        cleanup();
      };

      const onKeyDown = (key: KeyboardEvent) => {
        if (key.key === "Escape" && active) {
          key.preventDefault();
          rememberLanding();
          cleanup();
        }
      };

      cleanupRef.current = cleanup;
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("blur", onCancel);

      if (isTouch) {
        holdTimer = setTimeout(activate, TOUCH_HOLD_MS);
      }
    },
    [enabled, viewportRef],
  );

  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  return { drag, startFromPointer, onClickCapture };
}

/** One tab per target, in the session's strip order, draggable to reorder. */
export function BrowserTabStrip() {
  const session = useSession();
  const snapshot = useSessionSnapshot();
  const { features, recordings, targetFaviconUrl } = useWorkbench();
  const { open, changes } = useInputState();
  const showPresence = features.presence;
  const recordingTabs = new Set(
    recordings.recordings.filter(recordingRuns).map((recording) => recording.tab),
  );
  const [previewHandle] = useState(() => createHoverCardHandle<number>());
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const setViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node;
    setViewportElement(node);
  }, []);
  const tabsRef = useRef<HTMLDivElement>(null);
  const { targets, presence } = snapshot;

  const closePreview = useCallback(() => {
    if (previewHandle.isOpen) {
      previewHandle.close();
    }
  }, [previewHandle]);

  const { drag, startFromPointer, onClickCapture } = useTabDrag({
    viewportRef,
    targets,
    enabled: open && changes && targets.length > 1,
    onDragStart: closePreview,
    onReorder: (tab, before) => session.moveTab(tab, before),
  });

  const overflow = useStripOverflow(viewportRef, tabsRef, targets.length);
  useHorizontalWheel(viewportElement);
  useRevealSelected(viewportRef, snapshot.selected, drag !== null);

  if (targets.length === 0) {
    return (
      <div
        data-browser-tab-strip=""
        className="aperture:flex aperture:h-full aperture:min-w-0 aperture:flex-1 aperture:items-center aperture:gap-2 aperture:px-2 aperture:text-xs aperture:text-muted-foreground"
      >
        <span>No tabs</span>
        <NewTabButton disabled={!changes} onCreate={() => session.newTab()} />
      </div>
    );
  }

  const maskImage = fadeMask(overflow);

  return (
    <>
      <div
        data-browser-tab-strip=""
        data-dragging={drag !== null ? "" : undefined}
        onClickCapture={onClickCapture}
        className="aperture:flex aperture:h-full aperture:min-w-0 aperture:flex-1 aperture:items-end"
      >
        <div
          ref={setViewport}
          data-browser-tab-strip-viewport=""
          data-overflow-start={overflow.start ? "" : undefined}
          data-overflow-end={overflow.end ? "" : undefined}
          style={maskImage === undefined ? undefined : { maskImage, WebkitMaskImage: maskImage }}
          className="aperture:h-full aperture:min-w-0 aperture:flex-[0_1_auto] aperture:overflow-x-auto aperture:overflow-y-hidden aperture:[scrollbar-width:none] aperture:[&::-webkit-scrollbar]:hidden"
        >
          <div
            ref={tabsRef}
            data-browser-tab-strip-tabs=""
            // Under a finger a tab is as tall as the strip: nothing of it is too small to press.
            className="aperture:flex aperture:h-full aperture:items-end aperture:gap-0.5 aperture:pt-1 aperture:pl-1 aperture:after:w-1 aperture:after:shrink-0 aperture:pointer-coarse:pt-0"
          >
            {targets.map((target, index) => (
              <BrowserTab
                key={target.tab}
                target={target}
                index={index}
                active={target.tab === snapshot.selected}
                recording={recordingTabs.has(target.tab)}
                asksForFiles={snapshot.fileRequests.some((request) => request.tab === target.tab)}
                presence={showPresence ? presence : undefined}
                faviconSrc={targetFaviconUrl(target)}
                disabled={!open}
                changes={changes}
                drag={drag}
                onPointerDown={startFromPointer}
                previewHandle={previewHandle}
                onPreviewClose={closePreview}
              />
            ))}
          </div>
        </div>
        <div
          data-browser-tab-strip-new=""
          className="aperture:flex aperture:h-full aperture:shrink-0 aperture:items-end aperture:pr-1 aperture:pb-0.5 aperture:pointer-coarse:items-center aperture:pointer-coarse:pb-0"
        >
          <NewTabButton disabled={!changes} onCreate={() => session.newTab()} />
        </div>
      </div>
      <HoverCard handle={previewHandle}>
        {({ payload }) => {
          if (drag !== null) {
            return null;
          }
          const target = targets.find((current) => current.tab === payload);
          // The watched tab is in full view already.
          if (target === undefined || target.tab === snapshot.selected) {
            return null;
          }
          return <TabPreview target={target} />;
        }}
      </HoverCard>
    </>
  );
}

function dragStyleFor(index: number, drag: TabDragState | null): CSSProperties | undefined {
  if (drag === null) {
    return undefined;
  }
  if (index === drag.from) {
    return {
      transform: `translate3d(${drag.offset}px, 0, 0)`,
      zIndex: 20,
    };
  }
  let displace = 0;
  if (drag.from < drag.over && index > drag.from && index <= drag.over) {
    displace = -drag.shift;
  } else if (drag.from > drag.over && index >= drag.over && index < drag.from) {
    displace = drag.shift;
  }
  return {
    transform: `translate3d(${displace}px, 0, 0)`,
    transition: `transform ${DRAG_MOVE_MS}ms cubic-bezier(0.2, 0, 0, 1)`,
  };
}

function BrowserTab({
  target,
  index,
  active,
  recording,
  asksForFiles,
  presence,
  faviconSrc,
  disabled,
  changes,
  drag,
  onPointerDown,
  previewHandle,
  onPreviewClose,
}: {
  target: Target;
  index: number;
  active: boolean;
  recording: boolean;
  asksForFiles: boolean;
  presence: Presence | undefined;
  faviconSrc: string | undefined;
  disabled: boolean;
  /** This member may open, move and close tabs. */
  changes: boolean;
  drag: TabDragState | null;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, tab: number) => void;
  previewHandle: HoverCardHandle<number>;
  onPreviewClose: () => void;
}) {
  const session = useSession();
  const held = presence?.held.find((one) => one.tab === target.tab);
  const dragging = drag?.tab === target.tab;
  const watchers =
    presence?.members.filter(
      (member) =>
        member.id !== presence.you && (member.tab === target.tab || member.id === held?.holder),
    ) ?? [];
  // Someone asks this member for the tab: the tab says so too, also while another is watched.
  const askedOfYou = held?.holder === presence?.you && held?.askedBy !== undefined;

  const tab = (
    <div
      data-browser-tab=""
      data-tab={target.tab}
      data-active={active ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      style={dragStyleFor(index, drag)}
      className={cn(
        "aperture:group aperture:relative aperture:flex aperture:h-7 aperture:pointer-coarse:h-full aperture:flex-[1_1_13rem] aperture:max-w-[min(13rem,38vw)] aperture:min-w-28 aperture:items-center aperture:gap-1.5 aperture:rounded-t-lg aperture:border aperture:border-b-0 aperture:px-2 aperture:text-left aperture:text-xs aperture:transition-[background-color,border-color,color] aperture:select-none",
        active
          ? "aperture:border-border aperture:bg-background aperture:text-foreground"
          : "aperture:border-transparent aperture:bg-muted/55 aperture:text-muted-foreground aperture:hover:bg-muted",
        dragging &&
          "aperture:cursor-grabbing aperture:border-border aperture:bg-background aperture:shadow-md",
      )}
      onPointerDown={(event) => onPointerDown(event, target.tab)}
      onMouseDown={(event) => {
        // A middle click closes the tab and does not start the browser's scrolling.
        if (event.button === 1) {
          event.preventDefault();
        }
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && changes) {
          event.preventDefault();
          session.closeTab(target.tab);
        }
      }}
    />
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <HoverCardTrigger
            handle={previewHandle}
            payload={target.tab}
            delay={0}
            // Long enough to reach the next tab, which then takes the preview over.
            closeDelay={80}
            render={tab}
          />
        }
      >
        <button
          type="button"
          aria-current={active ? "page" : undefined}
          disabled={disabled}
          className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:items-center aperture:gap-1.5 aperture:self-stretch aperture:text-left aperture:outline-none"
          onClick={() => {
            onPreviewClose();
            session.select(target.tab);
          }}
        >
          <TabFavicon src={faviconSrc} />
          {recording ? (
            <>
              <span
                aria-hidden
                className="aperture:size-2 aperture:shrink-0 aperture:animate-pulse aperture:rounded-full aperture:bg-destructive"
              />
              <span className="aperture:sr-only">Being recorded</span>
            </>
          ) : null}
          {asksForFiles ? (
            <>
              <Paperclip
                aria-hidden
                className="aperture:size-3.5 aperture:shrink-0 aperture:text-amber-600 aperture:dark:text-amber-400"
              />
              <span className="aperture:sr-only">Asks for files</span>
            </>
          ) : null}
          <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate">
            {tabLabel(target)}
          </span>
        </button>
        {askedOfYou ? (
          <span
            title="Someone asks you for this tab"
            className="aperture:size-2 aperture:shrink-0 aperture:animate-pulse aperture:rounded-full aperture:bg-amber-500"
          />
        ) : null}
        <TabSoundButton target={target} />
        {watchers.length > 0 ? <TabWatchers watchers={watchers} holder={held?.holder} /> : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          // Small among the tabs, and pressed around it as well where a finger points.
          data-touch-dense=""
          className="aperture:relative aperture:-mr-1 aperture:size-5 aperture:shrink-0 aperture:opacity-55 aperture:group-hover:opacity-100 aperture:hover:opacity-100 aperture:pointer-coarse:opacity-100 aperture:pointer-coarse:after:absolute aperture:pointer-coarse:after:-inset-2.5"
          aria-label="Close tab"
          disabled={!changes}
          onClick={() => session.closeTab(target.tab)}
        >
          <X />
        </Button>
      </ContextMenuTrigger>
      <ContextMenuContent className="aperture:min-w-48">
        <WorkbenchMenuSlot name="menu.tab" kind="context" target={target} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function TabWatchers({
  watchers,
  holder,
}: {
  watchers: readonly Member[];
  holder: number | undefined;
}) {
  // The holder first: who drives the tab matters more than who watches it.
  const ordered = watchers.toSorted(
    (left, right) => Number(right.id === holder) - Number(left.id === holder),
  );
  const visible = ordered.slice(0, VISIBLE_WATCHERS);
  const overflow = ordered.length - visible.length;

  return (
    <span
      data-browser-tab-watchers=""
      className="aperture:flex aperture:shrink-0 aperture:-space-x-1"
    >
      {visible.map((member) => (
        <MemberDot key={member.id} member={member} holds={member.id === holder} />
      ))}
      {overflow > 0 ? (
        <span className="aperture:flex aperture:h-4 aperture:items-center aperture:rounded-full aperture:bg-muted aperture:px-1 aperture:text-[0.5rem] aperture:ring-1 aperture:ring-background">
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}

function NewTabButton({ disabled, onCreate }: { disabled: boolean; onCreate: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="aperture:shrink-0"
            aria-label="New tab"
            disabled={disabled}
            onClick={onCreate}
          />
        }
      >
        <Plus />
      </TooltipTrigger>
      <TooltipContent side="bottom">New tab</TooltipContent>
    </Tooltip>
  );
}

export function TabFavicon({ src }: { src: string | undefined }) {
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined);

  if (src === undefined || failedSrc === src) {
    return (
      <Globe2 className="aperture:size-3.5 aperture:shrink-0 aperture:text-muted-foreground" />
    );
  }

  return (
    <img
      src={src}
      alt=""
      // A page draws its icon for a light tab or for a dark one, and is shown on either.
      className="aperture:size-4 aperture:shrink-0 aperture:rounded-[3px] aperture:dark:bg-white/85 aperture:dark:ring-1 aperture:dark:ring-white/85"
      onError={() => setFailedSrc(src)}
    />
  );
}

export function tabLabel(target: Target): string {
  return target.title.trim() === "" ? simplifyUrl(target.url) : target.title;
}

function simplifyUrl(url: string): string {
  if (url === "" || url === "about:blank") {
    return "about:blank";
  }
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
}

/** Tells that a tab sounds, and mutes it for this client; shown for a muted tab too. */
function TabSoundButton({ target }: { target: Target }) {
  const { features } = useWorkbench();
  const sound = useTabSound(target);

  if (!features.sound || (!sound.sounds && !sound.muted)) {
    return null;
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="aperture:size-5 aperture:shrink-0"
      aria-label={sound.muted ? "Unmute tab" : "Mute tab"}
      aria-pressed={sound.muted}
      data-browser-tab-sound={sound.muted ? "muted" : "sounds"}
      onClick={sound.toggle}
    >
      {sound.muted ? <VolumeX /> : <Volume2 />}
    </Button>
  );
}

/** How wide a tab's preview is asked for: twice the popup's width, for sharp screens. */
const PREVIEW_WIDTH = 640;
const MAX_PREVIEWS = 64;

/** The preview each tab was last shown with, which is there at once the next time. */
const lastPreviews = new Map<string, string>();

/**
 * A tab's preview. One popup serves every tab: it fades in for the first one the pointer
 * is over, and moves along to the next.
 */
function TabPreview({ target }: { target: Target }) {
  // The popup is put in its place when it opens, and moves only from there on: a move
  // from where it was before it had a place is not one to show.
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPlaced(true));
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <HoverCardContent
      data-browser-tab-preview=""
      align="start"
      sideOffset={8}
      collisionPadding={16}
      positionerClassName={cn(
        "aperture:pointer-events-none",
        placed &&
          "aperture:transition-[top,left,right,bottom,transform] aperture:duration-200 aperture:ease-out",
      )}
      className="aperture:pointer-events-none aperture:flex aperture:w-80 aperture:max-w-[calc(100vw-2rem)] aperture:flex-col aperture:gap-2 aperture:p-2 aperture:transition-opacity aperture:duration-150 aperture:data-ending-style:opacity-0 aperture:data-starting-style:opacity-0"
    >
      <TabPreviewPicture key={target.tab} target={target} />
      <span className="aperture:truncate aperture:text-xs aperture:font-medium">
        {tabLabel(target)}
      </span>
      <span className="aperture:truncate aperture:font-mono aperture:text-xs aperture:text-muted-foreground">
        {target.url || "about:blank"}
      </span>
    </HoverCardContent>
  );
}

function TabPreviewPicture({ target }: { target: Target }) {
  const session = useSession();
  const baseUrl = session.screenshotUrl(target.tab, PREVIEW_WIDTH);
  const previewKey = `${baseUrl}\n${target.url}`;
  // Made when the tab's preview shows, so it is the page as it is then and not a picture
  // the browser kept.
  const [src] = useState(() => {
    const url = new URL(baseUrl);
    url.searchParams.set("at", String(Date.now()));
    return url.toString();
  });
  const [before] = useState(() => lastPreviews.get(previewKey));
  const [loaded, setLoaded] = useState(false);
  return (
    <div
      className="aperture:aspect-video aperture:w-full aperture:overflow-hidden aperture:rounded-md aperture:bg-muted aperture:bg-cover aperture:bg-top"
      // What the tab looked like the last time, until it is known what it looks like now.
      style={before === undefined ? undefined : { backgroundImage: `url("${before}")` }}
    >
      <img
        src={src}
        alt=""
        onLoad={() => {
          lastPreviews.delete(previewKey);
          lastPreviews.set(previewKey, src);
          if (lastPreviews.size > MAX_PREVIEWS) {
            const oldest = lastPreviews.keys().next().value;
            if (oldest !== undefined) {
              lastPreviews.delete(oldest);
            }
          }
          setLoaded(true);
        }}
        className={cn(
          "aperture:size-full aperture:object-cover aperture:object-top aperture:transition-opacity aperture:duration-150",
          loaded ? "aperture:opacity-100" : "aperture:opacity-0",
        )}
      />
    </div>
  );
}
