import { useRef, useState } from "react";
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
            The session's tabs. Choose one to watch it.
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
          role="list"
          className={cn(
            "aperture:grid aperture:auto-rows-min aperture:gap-3 aperture:px-3 aperture:pt-1 aperture:pb-[max(1rem,env(safe-area-inset-bottom))]",
            snaps
              ? "aperture:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]"
              : "aperture:grid-cols-2",
          )}
        >
          {targets.map((target) => (
            <TabCard
              key={target.tab}
              target={target}
              active={target.tab === snapshot.selected}
              presence={features.presence ? presence : undefined}
              faviconSrc={targetFaviconUrl(target)}
              wide={!snaps}
              closes={changes}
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
  onSelect: () => void;
  onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const inView = useInView(card);
  const swipe = useSwipeAway(closes, onClose);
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

  return (
    <div
      ref={card}
      role="listitem"
      data-tab-card={target.tab}
      data-active={active ? "" : undefined}
      // Across is the card's to be swiped away by; the sheet is dragged along the other way.
      data-base-ui-swipe-ignore="x"
      className={cn(
        "aperture:relative aperture:flex aperture:min-w-0 aperture:touch-pan-y aperture:flex-col aperture:overflow-hidden aperture:rounded-xl aperture:bg-card aperture:ring-1 aperture:ring-foreground/10",
        active && "aperture:ring-2 aperture:ring-primary",
      )}
      {...swipe}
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
function useSwipeAway(closes: boolean, onClose: () => void) {
  const [by, setBy] = useState<{ x: number; width: number; held: boolean }>();
  const from = useRef<{
    id: number;
    x: number;
    y: number;
    width: number;
    across: boolean;
    last: { x: number; at: number };
    speed: number;
  }>(undefined);
  const swiped = useRef(false);
  const back = () =>
    setBy((before) => (before === undefined ? before : { ...before, x: 0, held: false }));

  return {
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
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      swiped.current = false;
      if (!closes || !event.isPrimary || event.button !== 0) {
        from.current = undefined;
        return;
      }
      from.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        width: event.currentTarget.offsetWidth,
        across: false,
        last: { x: event.clientX, at: event.timeStamp },
        speed: 0,
      };
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      const began = from.current;
      if (began === undefined || began.id !== event.pointerId) {
        return;
      }
      const x = event.clientX - began.x;
      const y = event.clientY - began.y;
      if (!began.across) {
        if (Math.abs(y) >= SWIPE_BEGINS_PX && Math.abs(y) >= Math.abs(x)) {
          from.current = undefined;
          return;
        }
        if (Math.abs(x) < SWIPE_BEGINS_PX || Math.abs(x) <= Math.abs(y)) {
          return;
        }
        began.across = true;
        swiped.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      const elapsed = Math.max(event.timeStamp - began.last.at, 1);
      // Evened out over the last moves: the last one alone is no measure of a fling.
      began.speed = began.speed * 0.5 + ((event.clientX - began.last.x) / elapsed) * 0.5;
      began.last = { x: event.clientX, at: event.timeStamp };
      setBy({ x, width: began.width, held: true });
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
      const began = from.current;
      from.current = undefined;
      if (began === undefined || !began.across) {
        return;
      }
      const x = event.clientX - began.x;
      const flung = Math.abs(began.speed) >= FLUNG && Math.sign(began.speed) === Math.sign(x);
      if (Math.abs(x) < began.width * SWIPE_CLOSES && !flung) {
        back();
        return;
      }
      setBy({ x: Math.sign(x) * (began.width + 32), width: began.width, held: false });
      setTimeout(onClose, SWIPE_MOVES_MS);
      // A tab that stays open has its card back.
      setTimeout(back, CLOSES_WITHIN_MS);
    },
    onPointerCancel: () => {
      if (from.current?.across === true) {
        back();
      }
      from.current = undefined;
    },
    onClickCapture: (event: React.MouseEvent) => {
      if (swiped.current) {
        event.preventDefault();
        event.stopPropagation();
      }
      swiped.current = false;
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
