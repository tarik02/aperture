import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@aperture-browser/ui/components/context-menu";
import { type HoverCardHandle, HoverCardTrigger } from "@aperture-browser/ui/components/hover-card";
import { useSidebarVisible } from "@aperture-browser/ui/components/sidebar";
import { useStored } from "@aperture-browser/ui/hooks/use-stored";
import { cn } from "@aperture-browser/ui/utils";
import { TabFavicon, useTabsOnSide } from "@aperture-browser/session-react";
import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { useDraggable } from "@dnd-kit/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { Bookmark, ChevronRight, Plus, X } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useRef } from "react";
import { Unfolding } from "#/components/unfolding.tsx";
import { type AtHand, useIsKept, useKeepAtHand } from "#/features/at-hand/at-hand.queries.ts";
import { type Dragged, rowId, useIsHeld } from "#/features/at-hand/keep-by-dragging.tsx";
import { KeepItem } from "#/features/at-hand/keep-item.tsx";
import { useMay } from "#/features/auth/access.ts";
import {
  SessionContextItems,
  useSessionActions,
} from "#/features/session/session-actions-menu.tsx";
import { type ShownTab, useSessionPicture } from "#/features/session/session-picture.tsx";
import type { Session } from "#/features/session/session.queries.ts";
import { SideTabsInto, useIsWatched } from "#/features/session/side-tabs.ts";
import { useOnlooks } from "#/features/workspace/workspace.queries.ts";
import { consoleRuntime } from "#/lib/api.ts";
import { useCloseDrawer } from "#/lib/drawer.ts";
import { toastMutationError } from "#/lib/mutation-toast.ts";
import { queryKeys } from "#/lib/query-keys.ts";

/** The part of the sidebar a row is in: one thing may be in several. */
type Place = "tree" | "kept" | "kept-tabs";

export type Previewed = { readonly session: Session; readonly tab: number | null };

export const Previews = createContext<HoverCardHandle<Previewed> | null>(null);

const Flags = Schema.Record(Schema.String, Schema.Boolean);
const isFlags = Schema.is(Flags);
const NOTHING: typeof Flags.Type = {};

/**
 * Whether a part of the tree is open: as it is by itself, unless this browser had it
 * otherwise by hand. Only that is kept, so what opened by itself closes by itself too.
 */
export function useOpened(key: string, byItself: boolean) {
  const [flags, setFlags] = useStored("aperture.console.tree-by-hand", NOTHING, isFlags);
  const { [key]: byHand, ...others } = flags;
  return {
    open: byHand ?? byItself,
    setOpen: (open: boolean) => setFlags(open === byItself ? others : { ...flags, [key]: open }),
    /** Forgets that it was closed by hand: it is gone to, and opens by itself then. */
    unfold: () => {
      if (byHand === false) {
        setFlags(others);
      }
    },
  };
}

export const runs = (session: Session) =>
  session.unreachableSince === null &&
  (session.observedState === "running" || session.observedState === "restoring");

export const sessionName = (session: Session) => session.label ?? "Unnamed session";

/** Closes tabs of a session nobody here is connected to; none for who may not. */
function useCloseTab(session: Session) {
  const queries = useQueryClient();
  const onlooks = useOnlooks()(session.workspaceId);
  const may = useMay("sessions:write") && !onlooks && session.observedState === "running";
  const { mutate } = useMutation({
    mutationFn: (tab: number) =>
      consoleRuntime.runPromise(
        HttpClient.del(`${session.path}/targets/${tab}`).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
        ),
      ),
    onError: (error) => toastMutationError(error, "The tab was not closed"),
    onSettled: () => queries.invalidateQueries({ queryKey: queryKeys.tabs(session.id, "running") }),
  });
  return may ? mutate : undefined;
}

/** A small button at a row's end, there while the pointer is on the row. */
function RowButton({
  label,
  always = false,
  quiet = false,
  onClick,
  children,
}: {
  label: string;
  /** It is there without the pointer too. */
  always?: boolean;
  /** As faint as the workbench's own list has it, until the pointer is on the row. */
  quiet?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "aperture:size-5 aperture:shrink-0 aperture:items-center aperture:justify-center aperture:rounded-sm aperture:text-sidebar-foreground/60 aperture:hover:bg-sidebar-border aperture:hover:text-sidebar-foreground aperture:pointer-coarse:flex aperture:pointer-coarse:size-9 aperture:[&>svg]:size-3.5",
        always
          ? "aperture:flex"
          : "aperture:hidden aperture:group-focus-within/row:flex aperture:group-hover/row:flex",
        quiet &&
          "aperture:text-current aperture:opacity-55 aperture:group-hover/row:opacity-100 aperture:hover:opacity-100 aperture:pointer-coarse:opacity-100 aperture:[&>svg]:size-3",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Opens a new tab in a session and goes there, whether it is the one that is open, another
 * that runs, or one that rests and wakes for it.
 */
function NewTab({
  session,
  active,
  onOpen,
}: {
  session: Session;
  active: boolean;
  onOpen: () => void;
}) {
  const navigate = useNavigate();
  const closeDrawer = useCloseDrawer();
  const previews = useContext(Previews);
  const onlooks = useOnlooks()(session.workspaceId);
  const may = useMay("sessions:write") && !onlooks;
  const reached =
    session.path !== null &&
    session.unreachableSince === null &&
    session.observedState !== "gone" &&
    session.observedState !== "failed";
  return may && reached ? (
    <RowButton
      label="New tab"
      always={active}
      onClick={() => {
        previews?.close();
        closeDrawer();
        onOpen();
        void navigate({
          to: "/-/sessions/$sessionId",
          params: { sessionId: session.id },
          search: { new: true },
        });
      }}
    >
      <Plus />
    </RowButton>
  ) : null;
}

const SENSORS = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
    preventActivation: (event) =>
      !(event.target instanceof Element) || event.target.closest("button") !== null,
  }),
];

/** One line of the tree: a session or a tab, dragged and right-clicked as a whole. */
function Row({
  place,
  one,
  session,
  active = false,
  dimmed = false,
  before,
  icon,
  label,
  after,
  menu,
  data,
  onOpen,
}: {
  place: Place;
  one: AtHand;
  session: Session;
  active?: boolean;
  dimmed?: boolean;
  before?: ReactNode;
  icon: ReactNode;
  label: string;
  after?: ReactNode;
  menu?: ReactNode;
  data?: Record<`data-${string}`, string>;
  /** Besides going there. */
  onOpen?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeDrawer = useCloseDrawer();
  const previews = useContext(Previews);
  const keep = useKeepAtHand();
  const kept = useIsKept(one);
  const held = useIsHeld(one);
  useDraggable<Dragged>({
    id: rowId(place, one),
    element: ref,
    data: { one, icon, label },
    // For who keeps nothing at hand it is not disabled, which would tell whoever hears the
    // page that it cannot be opened either.
    sensors: keep === undefined ? [] : SENSORS,
  });

  /** A tab below its session, which looks as the workbench's own list has it. */
  const nested = one.tab !== null && place !== "kept";
  const mark =
    kept && keep !== undefined ? (
      <button
        type="button"
        data-console-kept-mark
        aria-label="Stop keeping at hand"
        title="Kept at hand: press to stop"
        onClick={() => keep({ one, kept: false })}
        className="aperture:flex aperture:size-5 aperture:shrink-0 aperture:items-center aperture:justify-center aperture:rounded-sm aperture:text-sidebar-foreground/50 aperture:hover:bg-sidebar-border aperture:hover:text-sidebar-foreground aperture:pointer-coarse:size-9"
      >
        <Bookmark className="aperture:size-3" />
      </button>
    ) : null;
  const row = (
    <div
      ref={ref}
      {...data}
      data-active={active ? "" : undefined}
      className={cn(
        "aperture:group/row aperture:flex aperture:h-7 aperture:w-full aperture:min-w-0 aperture:items-center aperture:gap-1 aperture:rounded-md aperture:pr-1 aperture:text-sm aperture:select-none aperture:hover:bg-sidebar-accent aperture:pointer-coarse:h-10",
        active &&
          (one.tab === null
            ? "aperture:bg-sidebar-accent aperture:font-medium"
            : // As the workbench's own list has it.
              "aperture:bg-background aperture:ring-1 aperture:ring-border aperture:ring-inset aperture:hover:bg-background"),
        nested && "aperture:text-xs",
        nested && !active && "aperture:text-muted-foreground",
        dimmed && "aperture:text-sidebar-foreground/55",
        // What is kept moves, and leaves its room empty; of all else a copy is taken.
        held && (place === "kept" ? "aperture:opacity-0" : "aperture:opacity-50"),
      )}
    />
  );
  return (
    <ContextMenu disabled={keep === undefined && !menu}>
      <ContextMenuTrigger
        render={
          // The whole row, so that the preview stands clear of the buttons at its end.
          <HoverCardTrigger
            handle={previews ?? undefined}
            payload={{ session, tab: one.tab }}
            delay={250}
            closeDelay={80}
            render={row}
          />
        }
      >
        {before}
        <Link
          to="/-/sessions/$sessionId"
          params={{ sessionId: session.id }}
          search={one.tab === null ? {} : { tab: one.tab }}
          draggable={false}
          onClick={(event) => {
            previews?.close();
            closeDrawer();
            // In a tab of the browser's own it is not opened here.
            if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
              onOpen?.();
            }
          }}
          className={cn(
            "aperture:flex aperture:h-full aperture:min-w-0 aperture:flex-1 aperture:items-center aperture:rounded-md aperture:outline-hidden aperture:ring-sidebar-ring aperture:ring-inset aperture:focus-visible:ring-2",
            before === undefined
              ? nested
                ? "aperture:pl-[9px]"
                : "aperture:pl-2"
              : // Room for the ring beside what is before it, with nothing moved by that.
                "aperture:-ml-1 aperture:pl-1",
            nested ? "aperture:gap-1.5" : "aperture:gap-2",
          )}
        >
          {icon}
          <span className="aperture:truncate">{label}</span>
        </Link>
        {/* Whichever of the two is always there is last, so that neither moves the other. */}
        {nested ? mark : after}
        {nested ? after : mark}
      </ContextMenuTrigger>
      <ContextMenuContent className="aperture:min-w-48">
        <KeepItem one={one} />
        {keep !== undefined && one.tab === null ? <ContextMenuSeparator /> : null}
        {menu}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export const tabTitle = (tab: ShownTab) => tab.title || tab.url || `Tab ${tab.tab}`;

export function TabRow({
  place,
  session,
  tab,
  data,
}: {
  place: Place;
  session: Session;
  tab: ShownTab;
  data?: Record<`data-${string}`, string>;
}) {
  const close = useCloseTab(session);
  const watched = useIsWatched(session.id, tab.tab);
  return (
    <Row
      place={place}
      one={{ sessionId: session.id, tab: tab.tab }}
      session={session}
      active={watched}
      dimmed={!runs(session)}
      data={{ "data-console-tree-tab": String(tab.tab), ...data }}
      icon={<TabFavicon src={tab.icon} />}
      label={tabTitle(tab)}
      after={
        close !== undefined ? (
          <RowButton
            label="Close tab"
            always={place !== "kept"}
            quiet={place !== "kept"}
            onClick={() => close(tab.tab)}
          >
            <X />
          </RowButton>
        ) : null
      }
      menu={
        close !== undefined ? (
          <ContextMenuItem onClick={() => close(tab.tab)}>
            <X />
            Close tab
          </ContextMenuItem>
        ) : null
      }
    />
  );
}

/** The tabs of a session as its node tells of them, which takes no connection to it. */
function SessionTabs({ place, session }: { place: Place; session: Session }) {
  const { strip } = useSessionPicture(session, useSidebarVisible());
  return strip.map((tab) => <TabRow key={tab.tab} place={place} session={session} tab={tab} />);
}

/**
 * The tabs below a session. Of the one that is open, `live`, its workbench lists them here
 * itself; until it is connected they are as its node tells, so that they do not go and
 * come back.
 */
function Branch({ place, session, live }: { place: Place; session: Session; live: boolean }) {
  const into = useContext(SideTabsInto);
  const takes = useCallback(
    (element: HTMLElement | null) => {
      if (element === null) {
        return undefined;
      }
      into?.(element);
      // Another branch may have them by now: only its own is given up.
      return () => into?.((now) => (now === element ? null : now));
    },
    [into],
  );
  return (
    <div className="aperture:ml-2.5 aperture:border-l aperture:border-sidebar-border aperture:py-0.5 aperture:pl-1.5">
      {live && into !== null ? (
        <div ref={takes} data-console-side-tabs className="aperture:peer" />
      ) : null}
      <div className="aperture:flex aperture:flex-col aperture:gap-0.5 aperture:peer-[:not(:empty)]:hidden">
        <SessionTabs place={place} session={session} />
      </div>
    </div>
  );
}

/** Folds and unfolds the tabs of a session. */
function Fold({ label, open, onFold }: { label: string; open: boolean; onFold: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`Tabs of ${label}`}
      onClick={onFold}
      className="aperture:flex aperture:h-full aperture:w-5 aperture:shrink-0 aperture:items-center aperture:justify-center aperture:text-sidebar-foreground/50 aperture:hover:text-sidebar-foreground"
    >
      <ChevronRight
        className={cn(
          "aperture:size-3.5 aperture:transition-transform",
          open && "aperture:rotate-90",
        )}
      />
    </button>
  );
}

const DOT: Partial<Record<Session["observedState"], string>> = {
  running: "aperture:bg-emerald-500",
  restoring: "aperture:bg-amber-500 aperture:animate-pulse",
  starting: "aperture:bg-amber-500 aperture:animate-pulse",
  failed: "aperture:bg-destructive",
};

const Dot = ({ session }: { session: Session }) => (
  <span
    title={session.unreachableSince === null ? session.observedState : "out of reach"}
    className={cn(
      "aperture:size-1.5 aperture:shrink-0 aperture:rounded-full",
      (session.unreachableSince === null ? DOT[session.observedState] : undefined) ??
        "aperture:bg-sidebar-foreground/25",
    )}
  />
);

/** A session, with its tabs below it while tabs are on the side. */
export function SessionRow({
  place,
  session,
  active,
  opened: { open, setOpen },
  onOpen,
  live,
  data,
}: {
  place: "tree" | "kept";
  session: Session;
  active: boolean;
  opened: ReturnType<typeof useOpened>;
  /** Besides going there. */
  onOpen: () => void;
  /** Its workbench lists its tabs here. */
  live: boolean;
  data: Record<`data-${string}`, string>;
}) {
  const side = useTabsOnSide();
  const navigate = useNavigate();
  const { actions, dialogs } = useSessionActions(session, () => {
    if (active) {
      void navigate({ to: "/-/sessions" });
    }
  });
  const label = sessionName(session);
  const fold = () => setOpen(!open);
  return (
    <>
      <Row
        place={place}
        one={{ sessionId: session.id, tab: null }}
        session={session}
        active={active}
        dimmed={!runs(session)}
        data={data}
        menu={
          <SessionContextItems actions={actions.filter(({ key }) => !active || key !== "open")} />
        }
        // The one that is open is there already: pressed again it folds, as a branch does.
        onOpen={active ? fold : onOpen}
        before={side ? <Fold label={label} open={open} onFold={fold} /> : undefined}
        icon={<Dot session={session} />}
        label={label}
        after={<NewTab session={session} active={active} onOpen={onOpen} />}
      />
      <Unfolding grows open={side && open}>
        <Branch place={place === "kept" ? "kept-tabs" : place} session={session} live={live} />
      </Unfolding>
      {dialogs}
    </>
  );
}
