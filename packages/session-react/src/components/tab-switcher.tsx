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
import { useDrag } from "@use-gesture/react";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schedule from "effect/Schedule";
import { Plus, Smartphone, X } from "lucide-react";
import type { Presence, Session, Target } from "@aperture-browser/session-client";
import { Button } from "@aperture-browser/ui/components/button";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  type DrawerSide,
} from "@aperture-browser/ui/components/drawer";
import { useDebouncedCallback } from "@aperture-browser/ui/hooks/use-debounced-callback";
import { useFork } from "@aperture-browser/ui/hooks/use-effect";
import { useInView } from "@aperture-browser/ui/hooks/use-element-size";
import { cn } from "@aperture-browser/ui/utils";
import { useInputState } from "../hooks/use-actions.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { TabFavicon, tabLabel } from "./browser-tab-strip.tsx";
import { automationName, MemberDot } from "./session-presence.tsx";

/** How much of the window's height the sheet takes: as it opens, and dragged up. */
const HEIGHTS = [0.5, 1];

/** How often the picture of a tab that is in view is asked for again. */
const PICTURE_EVERY_MS = 4000;
const MAX_PICTURES = 64;

/** How long a card is held still before it lifts to reorder instead of swiping or scrolling. */
const REORDER_HOLD_MS = 280;
/** How far the pointer may drift while holding before it counts as a swipe or scroll. */
const REORDER_SLOP_PX = 8;
/** Distance from the grid's top or bottom edge where dragging a card scrolls the list. */
const REORDER_SCROLL_EDGE_PX = 48;
/** Fastest vertical auto-scroll speed while reordering cards, in pixels per frame. */
const REORDER_SCROLL_MAX_PX = 12;
/** Duration of sibling card FLIP animations during reorder. */
const REORDER_FLIP_MS = 180;

/** The picture each tab was last shown with, which is there at once the next time. */
const lastPictures = new Map<string, { readonly tag: string | null; readonly url: string }>();

function rememberPicture(key: string, next: { readonly tag: string | null; readonly url: string }) {
  lastPictures.delete(key);
  lastPictures.set(key, next);
  if (lastPictures.size > MAX_PICTURES) {
    const oldest = lastPictures.keys().next().value;
    if (oldest !== undefined) {
      const evicted = lastPictures.get(oldest);
      lastPictures.delete(oldest);
      if (evicted !== undefined) {
        URL.revokeObjectURL(evicted.url);
      }
    }
  }
}

interface CardReorderState {
  readonly tab: number;
  readonly order: readonly number[];
  readonly dx: number;
  readonly dy: number;
}

/**
 * Long-press and drag any tab card across the 2D grid to reorder it. A quick swipe across
 * still closes the card and a quick vertical drag still scrolls the sheet.
 */
function useCardReorder({
  gridRef,
  targets,
  enabled,
  onReorder,
}: {
  gridRef: RefObject<HTMLDivElement | null>;
  targets: readonly Target[];
  enabled: boolean;
  onReorder: (tab: number, before: number | undefined) => void;
}) {
  const [reorder, setReorder] = useState<CardReorderState | null>(null);
  const suppressClick = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const flipRects = useRef<Map<number, { left: number; top: number }>>(new Map());
  const landingRef = useRef<{ tab: number; left: number; top: number } | null>(null);
  const grabRef = useRef<{
    tab: number;
    grabX: number;
    grabY: number;
    latestX: number;
    latestY: number;
  } | null>(null);

  const commitReorder = useEffectEvent(onReorder);

  const targetsKey = targets.map((target) => target.tab).join(",");
  useEffect(() => {
    cleanupRef.current?.();
  }, [targetsKey, enabled]);

  useEffect(() => () => cleanupRef.current?.(), []);

  // Re-anchor the dragged card to the pointer after its grid slot changes, FLIP siblings,
  // and glide the released card smoothly down into its settled slot.
  const orderKey = reorder?.order.join(",") ?? "";
  const reordering = reorder !== null;
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (grid === null) {
      flipRects.current.clear();
      return;
    }

    if (!reordering) {
      flipRects.current.clear();
      const landing = landingRef.current;
      if (landing === null) {
        return;
      }
      landingRef.current = null;
      const node = grid.querySelector<HTMLElement>(`[data-tab-card="${landing.tab}"]`);
      if (node === null) {
        return;
      }
      const after = node.getBoundingClientRect();
      const dx = landing.left - after.left;
      const dy = landing.top - after.top;
      node.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0) scale(1.04)`, zIndex: "30" },
          { transform: "translate3d(0, 0, 0) scale(1)", zIndex: "30" },
        ],
        { duration: REORDER_FLIP_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
      return;
    }

    const grab = grabRef.current;
    if (grab === null || orderKey === "") {
      flipRects.current.clear();
      return;
    }

    const beforeRects = flipRects.current;
    if (beforeRects.size > 0) {
      for (const node of grid.querySelectorAll<HTMLElement>("[data-tab-card]")) {
        const id = Number(node.dataset.tabCard);
        if (id === grab.tab) {
          continue;
        }
        const before = beforeRects.get(id);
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
          { duration: REORDER_FLIP_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
        );
      }
      beforeRects.clear();
    }

    const card = grid.querySelector<HTMLElement>(`[data-tab-card="${grab.tab}"]`);
    if (card !== null) {
      const gridRect = grid.getBoundingClientRect();
      const px = grab.latestX - gridRect.left + grid.scrollLeft;
      const py = grab.latestY - gridRect.top + grid.scrollTop;
      const dx = px - grab.grabX - card.offsetLeft;
      const dy = py - grab.grabY - card.offsetTop;
      setReorder((current) =>
        current === null || (current.dx === dx && current.dy === dy)
          ? current
          : { ...current, dx, dy },
      );
    }
  }, [gridRef, orderKey, reordering, targetsKey]);

  const startFromPointer = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, tab: number) => {
      if (!enabled || event.button !== 0) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest("[data-tab-card-close]") !== null
      ) {
        return;
      }
      const grid = gridRef.current;
      const element = event.currentTarget;
      if (grid === null) {
        return;
      }

      cleanupRef.current?.();

      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const initialOrder = targets.map((target) => target.tab);
      let currentOrder = [...initialOrder];
      let latestX = startX;
      let latestY = startY;
      let active = false;
      let holdTimer: ReturnType<typeof setTimeout> | undefined;
      let autoScrollFrame = 0;

      const updatePosition = () => {
        const grab = grabRef.current;
        if (!active || grab === null) {
          return;
        }
        grab.latestX = latestX;
        grab.latestY = latestY;

        const card = grid.querySelector<HTMLElement>(`[data-tab-card="${tab}"]`);
        if (card === null) {
          return;
        }
        const gridRect = grid.getBoundingClientRect();
        const px = latestX - gridRect.left + grid.scrollLeft;
        const py = latestY - gridRect.top + grid.scrollTop;
        const left = px - grab.grabX;
        const top = py - grab.grabY;
        const cx = left + card.offsetWidth / 2;
        const cy = top + card.offsetHeight / 2;

        // Check if the dragged card's center moved over another card's resting slot.
        let overTab: number | undefined;
        for (const node of grid.querySelectorAll<HTMLElement>("[data-tab-card]")) {
          const id = Number(node.dataset.tabCard);
          if (!Number.isFinite(id) || id === tab) {
            continue;
          }
          if (
            cx >= node.offsetLeft &&
            cx <= node.offsetLeft + node.offsetWidth &&
            cy >= node.offsetTop &&
            cy <= node.offsetTop + node.offsetHeight
          ) {
            overTab = id;
            break;
          }
        }

        if (overTab !== undefined) {
          const fromIndex = currentOrder.indexOf(tab);
          const toIndex = currentOrder.indexOf(overTab);
          if (fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex) {
            // Snapshot sibling screen positions before moving DOM order for FLIP.
            const rects = new Map<number, { left: number; top: number }>();
            for (const node of grid.querySelectorAll<HTMLElement>("[data-tab-card]")) {
              const id = Number(node.dataset.tabCard);
              if (Number.isFinite(id) && id !== tab) {
                const rect = node.getBoundingClientRect();
                rects.set(id, { left: rect.left, top: rect.top });
              }
            }
            flipRects.current = rects;
            const nextOrder = [...currentOrder];
            nextOrder.splice(fromIndex, 1);
            nextOrder.splice(toIndex, 0, tab);
            currentOrder = nextOrder;
          }
        }

        const dx = left - card.offsetLeft;
        const dy = top - card.offsetTop;
        setReorder({ tab, order: currentOrder, dx, dy });
      };

      const tickAutoScroll = () => {
        if (!active) {
          return;
        }
        const gridRect = grid.getBoundingClientRect();
        let delta = 0;
        if (latestY < gridRect.top + REORDER_SCROLL_EDGE_PX) {
          const ratio = Math.min(
            1,
            (gridRect.top + REORDER_SCROLL_EDGE_PX - latestY) / REORDER_SCROLL_EDGE_PX,
          );
          delta = -Math.ceil(ratio * REORDER_SCROLL_MAX_PX);
        } else if (latestY > gridRect.bottom - REORDER_SCROLL_EDGE_PX) {
          const ratio = Math.min(
            1,
            (latestY - (gridRect.bottom - REORDER_SCROLL_EDGE_PX)) / REORDER_SCROLL_EDGE_PX,
          );
          delta = Math.ceil(ratio * REORDER_SCROLL_MAX_PX);
        }
        if (delta !== 0) {
          const maxScroll = Math.max(0, grid.scrollHeight - grid.clientHeight);
          const next = Math.min(maxScroll, Math.max(0, grid.scrollTop + delta));
          if (next !== grid.scrollTop) {
            grid.scrollTop = next;
            updatePosition();
          }
        }
        autoScrollFrame = requestAnimationFrame(tickAutoScroll);
      };

      const onTouchMove = (touch: TouchEvent) => {
        if (!active) {
          return;
        }
        touch.preventDefault();
        touch.stopPropagation();
      };

      const activate = () => {
        if (active) {
          return;
        }
        const gridRect = grid.getBoundingClientRect();
        const px = latestX - gridRect.left + grid.scrollLeft;
        const py = latestY - gridRect.top + grid.scrollTop;
        grabRef.current = {
          tab,
          grabX: px - element.offsetLeft,
          grabY: py - element.offsetTop,
          latestX,
          latestY,
        };
        active = true;
        window.addEventListener("touchmove", onTouchMove, { passive: false, capture: true });
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          navigator.vibrate(10);
        }
        try {
          element.setPointerCapture(pointerId);
        } catch {
          // Synthetic pointer events in tests may not hold a live capture id.
        }
        updatePosition();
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
        grabRef.current = null;
        flipRects.current.clear();
        setReorder(null);
        if (cleanupRef.current === cleanup) {
          cleanupRef.current = null;
        }
      };

      const onPointerMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) {
          return;
        }
        latestX = move.clientX;
        latestY = move.clientY;
        if (!active) {
          if (Math.hypot(move.clientX - startX, move.clientY - startY) > REORDER_SLOP_PX) {
            cleanup();
          }
          return;
        }
        move.preventDefault();
        updatePosition();
      };

      const rememberLanding = () => {
        if (!active) {
          return;
        }
        const card = grid.querySelector<HTMLElement>(`[data-tab-card="${tab}"]`);
        if (card !== null) {
          const rect = card.getBoundingClientRect();
          landingRef.current = { tab, left: rect.left, top: rect.top };
        }
      };

      const onPointerUp = (up: PointerEvent) => {
        if (up.pointerId !== pointerId) {
          return;
        }
        const wasActive = active;
        const finalOrder = currentOrder;
        rememberLanding();
        cleanup();
        if (!wasActive) {
          return;
        }
        suppressClick.current = true;
        requestAnimationFrame(() => {
          suppressClick.current = false;
        });
        const changed = finalOrder.some((one, index) => one !== initialOrder[index]);
        if (changed) {
          const at = finalOrder.indexOf(tab);
          const before = at >= 0 ? finalOrder[at + 1] : undefined;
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
      holdTimer = setTimeout(activate, REORDER_HOLD_MS);
    },
    [enabled, gridRef, targets],
  );

  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  return { reorder, startFromPointer, onClickCapture };
}

export interface TabSwitcherProps {
  /** The edge of the window it comes in from: a side's where the phone is held on its side. */
  readonly side?: DrawerSide;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * The session's tabs as cards, each with a small picture of its page: the way from one tab
 * to another where there is no room for a row of them. It is a sheet over the window's
 * foot, half of the way up, that is dragged up for more of them and down to be rid of it;
 * a tab that is chosen and a press beside it are rid of it as well. At a side of the
 * window it is as tall as the window, with the cards two abreast, dragged to that side.
 */
export function TabSwitcher({ side = "bottom", open, onOpenChange }: TabSwitcherProps) {
  const session = useSession();
  const snapshot = useSessionSnapshot();
  const { features, targetFaviconUrl } = useWorkbench();
  const { changes } = useInputState();
  const snaps = side === "bottom";
  const { targets, presence } = snapshot;
  const gridRef = useRef<HTMLDivElement>(null);
  const [drawer, setDrawer] = useState<{ open: boolean; height: number | string | null }>({
    open,
    height: HEIGHTS[0] ?? null,
  });
  // Each time it opens it is part of the way up again.
  if (open && !drawer.open) {
    setDrawer({ open: true, height: HEIGHTS[0] ?? null });
  } else if (!open && drawer.open) {
    setDrawer({ open: false, height: drawer.height });
  }
  const height = drawer.height;
  const setHeight = (next: number | string | null) => setDrawer({ open, height: next });

  const { reorder, startFromPointer, onClickCapture } = useCardReorder({
    gridRef,
    targets,
    enabled: open && changes && targets.length > 1,
    onReorder: (tab, before) => session.moveTab(tab, before),
  });

  const shownTargets =
    reorder === null
      ? targets
      : reorder.order
          .map((tab) => targets.find((target) => target.tab === tab))
          .filter((target): target is Target => target !== undefined);

  return (
    <Drawer
      side={side}
      open={open}
      onOpenChange={onOpenChange}
      // Its height is this one's to say from the first, also while it has none to be at.
      snapPoint={height}
      onSnapPointChange={setHeight}
      {...(snaps ? { snapPoints: HEIGHTS } : {})}
    >
      <DrawerContent
        data-workbench-tab-switcher=""
        data-height={!snaps || height === HEIGHTS[1] ? "full" : "part"}
        className={cn(
          snaps &&
            "aperture:h-full aperture:pr-[env(safe-area-inset-right)] aperture:pl-[env(safe-area-inset-left)]",
        )}
      >
        <div className="aperture:flex aperture:h-13 aperture:shrink-0 aperture:items-center aperture:gap-2 aperture:pr-3 aperture:pl-4 aperture:select-none">
          <DrawerTitle className="aperture:min-w-0 aperture:flex-1 aperture:truncate">
            {targets.length === 1 ? "1 tab" : `${targets.length} tabs`}
          </DrawerTitle>
          <DrawerDescription className="aperture:sr-only">
            The session's tabs. Choose one to watch it, swipe one away to close it, or press and
            hold to move it.
          </DrawerDescription>
          <Button
            type="button"
            variant="secondary"
            data-tab-switcher-new=""
            disabled={!changes}
            onClick={() => {
              session.newTab();
              onOpenChange(false);
            }}
          >
            <Plus />
            New tab
          </Button>
        </div>
        <DrawerBody
          ref={gridRef}
          role="list"
          data-reordering={reorder !== null ? "" : undefined}
          data-base-ui-swipe-ignore={reorder !== null ? "" : undefined}
          onClickCapture={onClickCapture}
          className={cn(
            "aperture:relative aperture:grid aperture:auto-rows-min aperture:gap-3 aperture:px-3 aperture:pt-1 aperture:pb-[max(1rem,env(safe-area-inset-bottom))]",
            snaps
              ? "aperture:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]"
              : "aperture:grid-cols-2",
          )}
        >
          {shownTargets.map((target) => (
            <TabCard
              key={target.tab}
              target={target}
              active={target.tab === snapshot.selected}
              presence={features.presence ? presence : undefined}
              faviconSrc={targetFaviconUrl(target)}
              wide={!snaps}
              closes={changes && reorder === null}
              dragging={reorder?.tab === target.tab}
              dragOffset={
                reorder?.tab === target.tab ? { dx: reorder.dx, dy: reorder.dy } : undefined
              }
              onPointerDown={startFromPointer}
              onSelect={() => {
                session.select(target.tab);
                onOpenChange(false);
              }}
              onClose={() => session.closeTab(target.tab)}
            />
          ))}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function TabCard({
  target,
  active,
  presence,
  faviconSrc,
  wide,
  closes,
  dragging,
  dragOffset,
  onPointerDown,
  onSelect,
  onClose,
}: {
  target: Target;
  active: boolean;
  presence: Presence | undefined;
  faviconSrc: string | undefined;
  /** The picture is as a page on a phone held on its side: wider than tall. */
  wide: boolean;
  closes: boolean;
  dragging: boolean;
  dragOffset: { readonly dx: number; readonly dy: number } | undefined;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, tab: number) => void;
  onSelect: () => void;
  onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const inView = useInView(card);
  const swipe = useSwipeAway(card, closes, onClose);
  const label = tabLabel(target);
  const held = presence?.held.find((one) => one.tab === target.tab);
  const holder = presence?.members.find((member) => member.id === held?.holder);
  const watchers =
    presence?.members.filter((member) => member.tab === target.tab && member.id !== holder?.id) ??
    [];
  const holds =
    holder === undefined
      ? undefined
      : holder.id === presence?.you
        ? "You"
        : holder.agent
          ? automationName(holder)
          : holder.name;

  const dragStyle: CSSProperties | undefined =
    dragOffset === undefined
      ? undefined
      : {
          transform: `translate3d(${dragOffset.dx}px, ${dragOffset.dy}px, 0) scale(1.04)`,
          zIndex: 30,
        };

  return (
    <div
      ref={card}
      role="listitem"
      data-tab-card={target.tab}
      data-active={active ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      // Across is the card's to be swiped away by; all axes while reordering.
      data-base-ui-swipe-ignore={dragging ? "" : "x"}
      className={cn(
        "aperture:relative aperture:flex aperture:min-w-0 aperture:flex-col aperture:overflow-hidden aperture:rounded-xl aperture:bg-card aperture:ring-1 aperture:ring-foreground/10 aperture:select-none",
        dragging
          ? "aperture:touch-none aperture:shadow-xl aperture:ring-2 aperture:ring-primary"
          : "aperture:touch-pan-y",
        active && !dragging && "aperture:ring-2 aperture:ring-primary",
      )}
      {...swipe}
      style={dragStyle ?? swipe.style}
      onPointerDown={(event) => {
        swipe.onPointerDown?.(event);
        onPointerDown(event, target.tab);
      }}
    >
      <button
        type="button"
        aria-label={`Switch to ${label}`}
        aria-current={active ? "true" : undefined}
        className="aperture:absolute aperture:inset-0 aperture:z-10 aperture:rounded-xl aperture:outline-none aperture:focus-visible:ring-3 aperture:focus-visible:ring-ring/50"
        onClick={onSelect}
      />
      <div className="aperture:flex aperture:h-10 aperture:shrink-0 aperture:items-center aperture:gap-1.5 aperture:pl-2.5">
        <TabFavicon src={faviconSrc} />
        <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate aperture:text-xs aperture:font-medium">
          {label}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Close ${label}`}
          data-tab-card-close=""
          disabled={!closes}
          className="aperture:relative aperture:z-20 aperture:shrink-0 aperture:text-muted-foreground"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <TabPicture target={target} asked={inView} wide={wide} />
      <div className="aperture:flex aperture:h-8 aperture:shrink-0 aperture:items-center aperture:gap-1.5 aperture:px-2.5 aperture:text-[0.6875rem] aperture:text-muted-foreground">
        {target.mobile ? (
          <Smartphone
            aria-label="Shown as on a phone"
            className="aperture:size-3 aperture:shrink-0"
          />
        ) : null}
        <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate">
          {hostOf(target.url)}
        </span>
        {holder === undefined ? null : (
          <span
            data-tab-card-holder=""
            className="aperture:flex aperture:max-w-[60%] aperture:shrink-0 aperture:items-center aperture:gap-1"
          >
            <MemberDot member={holder} holds />
            <span className="aperture:truncate aperture:text-foreground">{holds}</span>
          </span>
        )}
        {watchers.slice(0, 3).map((member) => (
          <MemberDot key={member.id} member={member} holds={false} />
        ))}
      </div>
    </div>
  );
}

/** How far across a finger goes on a card before it swipes the card and presses nothing. */
const SWIPE_BEGINS_PX = 10;
/** How much of its width a card is swiped before it goes as it is let go. */
const SWIPE_CLOSES = 0.35;
/** How fast a card is flung, in pixels a millisecond, to go however little it was swiped. */
const FLUNG = 0.5;
/** How long a card takes to go, or to come back. */
const SWIPE_MOVES_MS = 180;
/** How long a card that went waits for its tab to close before it is back. */
const CLOSES_WITHIN_MS = 2000;

/**
 * A card that a finger swipes across, and that follows it: let go far enough or flung,
 * it goes the way it was swiped and its tab is closed; or it comes back. A swipe that
 * goes along the cards' way is theirs to scroll by, and a swipe presses nothing.
 */
function useSwipeAway(
  card: React.RefObject<HTMLElement | null>,
  closes: boolean,
  onClose: () => void,
) {
  const [by, setBy] = useState<{ x: number; width: number; held: boolean }>();
  const closesRef = useRef(closes);
  closesRef.current = closes;
  const back = () =>
    setBy((before) => (before === undefined ? before : { ...before, x: 0, held: false }));
  const close = useDebouncedCallback(onClose, SWIPE_MOVES_MS);
  // A tab that stays open has its card back.
  const comeBack = useDebouncedCallback(back, CLOSES_WITHIN_MS);

  useEffect(() => {
    if (!closes) {
      setBy(undefined);
    }
  }, [closes]);

  const bind = useDrag(
    ({ active, tap, canceled, cancel, xy, initial, swipe: [flung] }) => {
      if (!closesRef.current) {
        cancel();
        setBy(undefined);
        return;
      }
      // All the way the finger went, not what of it was past where the swipe began.
      const x = xy[0] - initial[0];
      const width = card.current?.offsetWidth ?? 0;
      if (tap || width === 0) {
        return;
      }
      if (active) {
        setBy({ x, width, held: true });
      } else if (canceled || (flung === 0 && Math.abs(x) < width * SWIPE_CLOSES)) {
        back();
      } else {
        setBy({ x: (flung === 0 ? Math.sign(x) : flung) * (width + 32), width, held: false });
        close();
        comeBack();
      }
    },
    {
      enabled: closes,
      axis: "x",
      filterTaps: true,
      threshold: SWIPE_BEGINS_PX,
      swipe: { velocity: FLUNG },
    },
  );

  return {
    ...bind(),
    style:
      by === undefined
        ? undefined
        : {
            translate: `${by.x}px 0`,
            opacity: 1 - Math.min(Math.abs(by.x) / by.width, 1) * 0.7,
            transition: by.held
              ? "none"
              : `translate ${SWIPE_MOVES_MS}ms ease-out, opacity ${SWIPE_MOVES_MS}ms ease-out`,
          },
  };
}

/** What a tab's address says of where its page is from. */
export function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host === ""
      ? parsed.protocol.replace(/:$/u, "")
      : parsed.host.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

function TabPicture({ target, asked, wide }: { target: Target; asked: boolean; wide: boolean }) {
  const session = useSession();
  const src = useTabPicture(session, target, asked);
  return (
    <div
      className={cn(
        "aperture:w-full aperture:overflow-hidden aperture:bg-muted",
        wide ? "aperture:aspect-[16/9]" : "aperture:aspect-[4/3]",
      )}
    >
      {src === undefined ? null : (
        <img
          src={src}
          alt=""
          data-tab-card-picture=""
          className="aperture:size-full aperture:object-cover aperture:object-left-top"
        />
      )}
    </div>
  );
}

/**
 * A tab's small picture, asked for again every while for as long as it is `asked` for.
 * The session makes one in a while and tells when it is the one this browser has already,
 * which then keeps the picture it shows.
 */
function useTabPicture(session: Session, target: Target, asked: boolean): string | undefined {
  // By the target and not by the tab's number: another session's tab may have the number.
  const key = target.id;
  const [src, setSrc] = useState(() => lastPictures.get(key)?.url);
  const tab = target.tab;

  useFork(() => {
    if (!asked) {
      return undefined;
    }
    const look = HttpClient.get(session.previewUrl(tab)).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-cache" }),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((answer) => {
        const tag = answer.headers.etag ?? null;
        const before = lastPictures.get(key);
        if (before !== undefined && tag !== null && before.tag === tag) {
          return Effect.void;
        }
        return answer.arrayBuffer.pipe(
          Effect.tap((bytes) =>
            Effect.sync(() => {
              const blob = new Blob([bytes], { type: answer.headers["content-type"] ?? "" });
              const url = URL.createObjectURL(blob);
              rememberPicture(key, { tag, url });
              setSrc(url);
              if (before !== undefined) {
                // After the picture that replaces it is shown.
                setTimeout(() => URL.revokeObjectURL(before.url), 1000);
              }
            }),
          ),
        );
      }),
      // A picture that does not come leaves the one there is, or none.
      Effect.ignore,
    );

    return look.pipe(Effect.repeat(Schedule.spaced(PICTURE_EVERY_MS)), Effect.asVoid);
  }, [session, tab, key, asked]);

  return src;
}
