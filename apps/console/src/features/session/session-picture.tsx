import { useFork } from "@aperture-browser/ui/hooks/use-effect";
import { cn } from "@aperture-browser/ui/utils";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { AppWindow } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { restedAt, type Session, useSessionTabsQuery } from "#/features/session/session.queries.ts";

/** A tab of a session, with where its small picture and its page's icon are. */
export type ShownTab = {
  tab: number;
  title: string;
  url: string;
  /** None where there is no picture of it. */
  picture: string | undefined;
  icon: string | undefined;
  /** It is the tab watched last, which whoever opens the session watches. */
  watched: boolean;
};

/**
 * The tabs of a session, and where the picture of what it shows is: of the tab watched
 * last, as it is while it runs and as it was suspended while it rests. Its node answers
 * either at the same address, and looking is no use of the session.
 */
export function useSessionPicture(session: Session, enabled = true) {
  const shown = useSessionTabsQuery(session, enabled);
  const { path } = session;
  const told = shown.data?.shown ?? null;
  // What the page shows changes while its address does not: each answer is of its own time.
  const at = shown.data?.at ?? 0;
  // An icon changes with its site, which is not looked at for each answer.
  const runs = session.observedState === "running" || session.observedState === "restoring";
  const iconAt = runs ? "running" : restedAt(session);
  const listed: ReadonlyArray<ShownTab> =
    path === null || told === null
      ? []
      : told.tabs.map((tab) => ({
          tab: tab.tab,
          title: tab.title,
          url: tab.url,
          picture: tab.picture ? `${path}/previews/${tab.tab}?at=${at}` : undefined,
          icon: tab.icon === null ? undefined : `${path}/previews/${tab.tab}/favicon?at=${iconAt}`,
          watched: tab.tab === told.watched,
        }));
  const tabs = listed.toSorted((one, other) => one.tab - other.tab);
  // Whoever opens the session watches the newest where none was watched.
  const target = tabs.find((tab) => tab.watched) ?? tabs.at(-1);
  const source =
    !enabled || path === null || shown.data === undefined
      ? undefined
      : (target?.picture ??
        // Where no tab has one, as of a session suspended before its tabs were kept: what
        // it showed as it last rested.
        `${path}/preview.png?at=${at}`);
  return {
    source,
    target,
    /** Its node told which tabs it has, if none. */
    told: told !== null,
    tabs,
    /** The tabs as they stand in the session's strip, where whoever is in it orders them. */
    strip: listed,
    more: tabs.length - 1,
  };
}

type SessionPictureProps = {
  source: string | undefined;
  className?: string;
  /** Classes for the mark that stands where there is no picture. */
  markClassName?: string;
};

/**
 * The picture at the address, once it has come: the one before stays until then, so that a
 * picture asked for anew does not blink out while it loads. One that does not come leaves the
 * one before where there is one.
 */
function useLoaded(source: string | undefined) {
  const [loaded, setLoaded] = useState<string>();
  const shown = useRef<string>(undefined);
  useFork(() => {
    if (source === undefined) {
      return undefined;
    }
    // Fetched in place of preloaded: a picture its session will not have kept is asked for
    // anew when an image is pointed at it, and blinks out all the same.
    return HttpClient.get(source).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((answer) =>
        Effect.map(
          answer.arrayBuffer,
          (bytes) => new Blob([bytes], { type: answer.headers["content-type"] ?? "" }),
        ),
      ),
      Effect.tap((picture) =>
        Effect.sync(() => {
          const before = shown.current;
          shown.current = URL.createObjectURL(picture);
          setLoaded(shown.current);
          // Let go once the new one is drawn in its place.
          if (before !== undefined) {
            requestAnimationFrame(() => requestAnimationFrame(() => URL.revokeObjectURL(before)));
          }
        }),
      ),
      Effect.ignore,
    );
  }, [source]);
  useEffect(
    () => () => {
      if (shown.current !== undefined) {
        URL.revokeObjectURL(shown.current);
      }
    },
    [],
  );
  return source === undefined ? undefined : loaded;
}

/** A session's picture, and a mark in its place where it has none. */
export function SessionPicture({ source, className, markClassName }: SessionPictureProps) {
  const loaded = useLoaded(source);
  if (loaded === undefined) {
    return (
      <span
        className={cn(
          "aperture:flex aperture:size-full aperture:items-center aperture:justify-center aperture:text-muted-foreground",
          className,
        )}
      >
        <AppWindow className={cn("aperture:size-8", markClassName)} />
      </span>
    );
  }
  return (
    // Dragged, the card it is on goes, and not the picture.
    <img
      alt=""
      src={loaded}
      draggable={false}
      className={cn("aperture:size-full aperture:object-cover aperture:object-top", className)}
    />
  );
}

/** The icon of a tab's page; nothing where its page has none. */
export function TabIcon({ source, className }: { source: string | undefined; className?: string }) {
  const [missing, setMissing] = useState<string>();
  return source === undefined || missing === source ? null : (
    <img
      alt=""
      aria-hidden
      src={source}
      draggable={false}
      onError={() => setMissing(source)}
      className={cn("aperture:size-4 aperture:shrink-0 aperture:object-contain", className)}
    />
  );
}
