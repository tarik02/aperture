import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RestrictToHorizontalAxis } from "@dnd-kit/abstract/modifiers";
import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import type { Data } from "@dnd-kit/abstract";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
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
import {
  horizontalFadeMask,
  useHorizontalOverflow,
  useHorizontalWheel,
  useRevealHorizontal,
} from "@aperture-browser/ui/hooks/use-horizontal-scroll";
import { cn } from "@aperture-browser/ui/utils";
import { useInputState, useTabSound } from "../hooks/use-actions.ts";
import { recordingRuns } from "../hooks/use-recordings.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { WorkbenchMenuSlot, WorkbenchSlot } from "../workbench/slot.tsx";
import { MemberDot } from "./session-presence.tsx";
import { TabAutoCloseBadge, TabAutoCloseNote } from "./tab-auto-close.tsx";

const VISIBLE_WATCHERS = 3;
const FADE_PX = 20;
const TAB_TRANSITION = {
  duration: 250,
  easing: "cubic-bezier(0.25, 1, 0.5, 1)",
  idle: true,
} as const;

/** What a tab is as it is dragged, and the only thing it makes room for. */
const TAB = "tab";

const TAB_SENSORS = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
    preventActivation: (event) =>
      !(event.target instanceof Element) || event.target.closest('[data-slot="button"]') !== null,
  }),
];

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
  const newButtonRef = useRef<HTMLDivElement>(null);
  const lastNewLeftRef = useRef<{ count: number; left: number } | null>(null);
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const [tabsElement, setTabsElement] = useState<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const suppressClickRef = useRef(false);
  const setViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node;
    setViewportElement(node);
  }, []);
  const { targets, presence } = snapshot;
  const canReorder = open && changes && targets.length > 1;

  const modifiers = useMemo(
    () => [
      RestrictToHorizontalAxis,
      RestrictToElement.configure({ element: () => viewportRef.current }),
    ],
    [],
  );

  const closePreview = useCallback(() => {
    if (previewHandle.isOpen) {
      previewHandle.close();
    }
  }, [previewHandle]);

  const overflow = useHorizontalOverflow(viewportElement, tabsElement, targets.length);
  const overflows = overflow.start || overflow.end;
  useHorizontalWheel(viewportElement);
  useRevealHorizontal(
    viewportElement,
    snapshot.selected === undefined
      ? undefined
      : `[data-browser-tab][data-tab="${snapshot.selected}"]`,
    { padding: FADE_PX, paused: dragging },
  );

  // Keep the recorded "+" position fresh across resizes so FLIP only animates tab-count changes.
  useEffect(() => {
    const sync = () => {
      const element = newButtonRef.current;
      if (element !== null && lastNewLeftRef.current !== null) {
        lastNewLeftRef.current = {
          count: lastNewLeftRef.current.count,
          left: element.getBoundingClientRect().left,
        };
      }
    };
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  // Slide the trailing "+" button alongside tabs when opening/closing tabs shifts the strip end.
  useLayoutEffect(() => {
    const element = newButtonRef.current;
    if (element === null) {
      lastNewLeftRef.current = null;
      return;
    }
    const nextLeft = element.getBoundingClientRect().left;
    const prev = lastNewLeftRef.current;
    lastNewLeftRef.current = { count: targets.length, left: nextLeft };
    if (prev === null || prev.count === targets.length || dragging) {
      return;
    }
    const dx = prev.left - nextLeft;
    if (Math.abs(dx) < 1) {
      return;
    }
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduced || typeof element.animate !== "function") {
      return;
    }
    for (const animation of element.getAnimations()) {
      animation.cancel();
    }
    element.animate([{ transform: `translate3d(${dx}px, 0, 0)` }, { transform: "none" }], {
      duration: TAB_TRANSITION.duration,
      easing: TAB_TRANSITION.easing,
    });
  }, [targets.length, dragging]);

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

  const maskImage = horizontalFadeMask(overflow, FADE_PX);

  return (
    <>
      <div
        data-browser-tab-strip=""
        data-dragging={dragging ? "" : undefined}
        onClickCapture={(event) => {
          if (suppressClickRef.current) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        className="aperture:flex aperture:h-full aperture:min-w-0 aperture:flex-1 aperture:items-end"
      >
        <div
          ref={setViewport}
          data-browser-tab-strip-viewport=""
          data-overflow-start={overflow.start ? "" : undefined}
          data-overflow-end={overflow.end ? "" : undefined}
          style={maskImage === undefined ? undefined : { maskImage, WebkitMaskImage: maskImage }}
          // Above the "+" that slides to its place: from where it was it may cross a tab,
          // which then still takes the press.
          className={cn(
            "aperture:relative aperture:z-10 aperture:h-full aperture:min-w-0 aperture:flex-[0_1_auto] aperture:[scrollbar-width:none] aperture:[&::-webkit-scrollbar]:hidden",
            overflows && "aperture:overflow-x-auto aperture:overflow-y-hidden",
          )}
        >
          <DragDropProvider
            modifiers={modifiers}
            onDragStart={() => {
              suppressClickRef.current = true;
              setDragging(true);
              closePreview();
            }}
            onDragEnd={(event) => {
              setDragging(false);
              requestAnimationFrame(() => {
                suppressClickRef.current = false;
              });
              if (event.canceled) {
                return;
              }
              const { source } = event.operation;
              if (!isSortable(source) || source.initialIndex === source.index) {
                return;
              }
              const tab = Number(source.id);
              const without = targets.filter((target) => target.tab !== tab);
              session.moveTab(tab, without[source.index]?.tab);
            }}
          >
            <div
              ref={setTabsElement}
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
                  canReorder={canReorder}
                  previewHandle={previewHandle}
                  onPreviewClose={closePreview}
                />
              ))}
            </div>
          </DragDropProvider>
        </div>
        <div
          ref={newButtonRef}
          data-browser-tab-strip-new=""
          className="aperture:flex aperture:h-full aperture:shrink-0 aperture:items-end aperture:pr-1 aperture:pb-0.5 aperture:pointer-coarse:items-center aperture:pointer-coarse:pb-0"
        >
          <NewTabButton disabled={!changes} onCreate={() => session.newTab()} />
        </div>
      </div>
      <HoverCard handle={previewHandle}>
        {({ payload }) => {
          if (dragging) {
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

export function BrowserTab({
  target,
  vertical = false,
  index,
  active,
  recording,
  asksForFiles,
  presence,
  faviconSrc,
  disabled,
  changes,
  canReorder,
  dragData,
  previewHandle,
  onPreviewClose,
}: {
  target: Target;
  /** It is one of a list, and not of the strip. */
  vertical?: boolean;
  index: number;
  active: boolean;
  recording: boolean;
  asksForFiles: boolean;
  presence: Presence | undefined;
  faviconSrc: string | undefined;
  disabled: boolean;
  /** This member may open, move and close tabs. */
  changes: boolean;
  canReorder: boolean;
  /** What it carries as it is dragged, for the page, which draws it under the pointer then. */
  dragData?: Data | undefined;
  previewHandle: HoverCardHandle<number>;
  onPreviewClose: () => void;
}) {
  const session = useSession();
  const { ref, isDragSource } = useSortable({
    id: target.tab,
    index,
    type: TAB,
    accept: TAB,
    data: dragData,
    sensors: TAB_SENSORS,
    disabled: !canReorder,
    transition: TAB_TRANSITION,
  });
  const held = presence?.held.find((one) => one.tab === target.tab);
  const watchers =
    presence?.members.filter(
      (member) =>
        member.id !== presence.you && (member.tab === target.tab || member.id === held?.holder),
    ) ?? [];
  // Someone asks this member for the tab: the tab says so too, also while another is watched.
  const askedOfYou = held?.holder === presence?.you && held?.askedBy !== undefined;

  const tab = (
    <div
      ref={ref}
      data-browser-tab=""
      data-tab={target.tab}
      data-active={active ? "" : undefined}
      data-dragging={isDragSource ? "" : undefined}
      className={cn(
        "aperture:group aperture:relative aperture:flex aperture:h-7 aperture:items-center aperture:gap-1.5 aperture:border aperture:px-2 aperture:text-left aperture:text-xs aperture:transition-[background-color,border-color,color] aperture:select-none",
        vertical
          ? "aperture:w-full aperture:min-w-0 aperture:rounded-md aperture:pointer-coarse:h-10"
          : "aperture:max-w-[min(13rem,38vw)] aperture:min-w-28 aperture:flex-[1_1_13rem] aperture:rounded-t-lg aperture:border-b-0 aperture:pointer-coarse:h-full",
        active
          ? "aperture:border-border aperture:bg-background aperture:text-foreground"
          : cn(
              "aperture:border-transparent aperture:text-muted-foreground aperture:hover:bg-muted",
              !vertical && "aperture:bg-muted/55",
            ),
        isDragSource &&
          (dragData === undefined
            ? "aperture:cursor-grabbing aperture:border-border aperture:bg-background aperture:shadow-md"
            : "aperture:opacity-50"),
      )}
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
            // Wait briefly so sweeping across or clicking a tab does not trigger a full-frame
            // screenshot capture right before switching to it.
            delay={250}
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
          onPointerDown={(event) => {
            // Switch desktop tabs on press like native browser tabs; touch keeps `onClick` so
            // horizontal scrolling and long-press drags do not switch tabs.
            if (event.button === 0 && event.pointerType !== "touch" && !disabled) {
              onPreviewClose();
              session.select(target.tab);
            }
          }}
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
          <WorkbenchSlot name="tab.marks" target={target} />
          <TabAutoCloseBadge target={target} />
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
      // As wide as an icon with what is beside it, so that the titles of a list line up.
      <Globe2 className="aperture:mx-px aperture:size-3.5 aperture:shrink-0 aperture:text-muted-foreground" />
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
/** How long a preview that opens takes to be in its place and in full view. */
const PREVIEW_SETTLES_MS = 200;

/** The preview each tab was last shown with, which is there at once the next time. */
const lastPreviews = new Map<string, string>();

/**
 * A tab's preview. One popup serves every tab: it fades in for the first one the pointer
 * is over, and moves along the strip to the next.
 */
export function TabPreview({
  target,
  side = "bottom",
}: {
  target: Target;
  side?: "bottom" | "right";
}) {
  // The popup is put in its place when it opens, and moves only from there on: a move
  // from where it was before it had a place is not one to show. It is told by the popup
  // itself, which goes as it closes while this stays.
  const [placed, setPlaced] = useState(false);
  const settle = useCallback((popup: HTMLElement | null) => {
    if (popup === null) {
      return undefined;
    }
    const timer = setTimeout(() => setPlaced(true), PREVIEW_SETTLES_MS);
    return () => {
      clearTimeout(timer);
      setPlaced(false);
    };
  }, []);

  return (
    <HoverCardContent
      ref={settle}
      data-browser-tab-preview=""
      side={side}
      align="start"
      sideOffset={side === "right" ? 12 : 8}
      collisionPadding={16}
      positionerClassName={cn(
        "aperture:pointer-events-none",
        placed &&
          side === "bottom" &&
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
      <TabAutoCloseNote target={target} />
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
