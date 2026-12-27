import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { DragDropProvider, useDraggable } from "@dnd-kit/react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@aperture-browser/ui/components/context-menu";
import {
  createHoverCardHandle,
  HoverCard,
  HoverCardContent,
  type HoverCardHandle,
  HoverCardTrigger,
} from "@aperture-browser/ui/components/hover-card";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  useSidebarVisible,
} from "@aperture-browser/ui/components/sidebar";
import { useStored } from "@aperture-browser/ui/hooks/use-stored";
import { cn } from "@aperture-browser/ui/utils";
import { TabFavicon, useTabsOnSide } from "@aperture-browser/session-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { Bookmark, BookmarkX, ChevronRight, Plus, X } from "lucide-react";
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  type AtHand,
  atHandKey,
  useAtHandQuery,
  useKeepAtHand,
} from "#/features/at-hand/at-hand.queries.ts";
import { dragAt, dropAt, useDropping } from "#/features/at-hand/dropping.ts";
import { useMay } from "#/features/auth/access.ts";
import {
  SessionContextItems,
  useSessionActions,
} from "#/features/session/session-actions-menu.tsx";
import {
  SessionPicture,
  type ShownTab,
  useSessionPicture,
} from "#/features/session/session-picture.tsx";
import { type Session, useSessionsQuery } from "#/features/session/session.queries.ts";
import { useOnlooks, useWorkspacesQuery } from "#/features/workspace/workspace.queries.ts";
import { consoleRuntime } from "#/lib/api.ts";
import { useIsWatched } from "#/features/session/side-tabs.ts";
import { Unfolding } from "#/components/unfolding.tsx";
import { useCloseDrawer } from "#/lib/drawer.ts";
import { toastMutationError } from "#/lib/mutation-toast.ts";
import { queryKeys } from "#/lib/query-keys.ts";

/** Takes the element the open session's workbench lists its tabs in. */
export const SideTabsInto = createContext<Dispatch<SetStateAction<HTMLElement | null>> | null>(
  null,
);

/** How many sessions a workspace shows before the rest is asked for. */
const SHOWN_MOST = 8;
const PERSONAL = "personal";

type Previewed = { readonly session: Session; readonly tab: number | null };

const Previews = createContext<HoverCardHandle<Previewed> | null>(null);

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

/**
 * For who keeps nothing at hand: no way to drag the rows, and not rows that are disabled,
 * which tells whoever hears the page that they cannot be opened either.
 */
const NO_SENSORS: typeof SENSORS = [];

const isFlags = (value: unknown): value is Record<string, boolean> =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every((one) => typeof one === "boolean");
const NOTHING: Record<string, boolean> = {};

/**
 * Whether a part of the tree is open: as it is by itself, unless this browser had it
 * otherwise by hand. Only that is kept, so what opened by itself closes by itself too.
 */
function useOpened(key: string, byItself: boolean) {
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

const runs = (session: Session) =>
  session.unreachableSince === null &&
  (session.observedState === "running" || session.observedState === "restoring");

/** Closes tabs of a session nobody here is connected to. */
function useTabActions(session: Session) {
  const queries = useQueryClient();
  const onlooks = useOnlooks()(session.workspaceId);
  const may = useMay("sessions:write") && !onlooks && session.observedState === "running";
  const ask = (request: HttpClientRequest.HttpClientRequest, failed: string) => {
    void consoleRuntime
      .runPromise(
        HttpClient.execute(request).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk)),
      )
      .catch((error: unknown) => toastMutationError(error, failed))
      .finally(() =>
        queries.invalidateQueries({ queryKey: queryKeys.tabs(session.id, "running") }),
      );
  };
  return {
    may,
    close: (tab: number) =>
      ask(HttpClientRequest.delete(`${session.path}/targets/${tab}`), "The tab was not closed"),
  };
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
  /** The part of the tree it is in: one thing may be in several. */
  place: string;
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
  const kept = (useAtHandQuery().data ?? []).some((other) => atHandKey(other) === atHandKey(one));
  const { isDragSource } = useDraggable({
    id: `${place}:${atHandKey(one)}`,
    element: ref,
    data: { one },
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
        isDragSource && "aperture:cursor-grabbing aperture:bg-sidebar-accent aperture:shadow-md",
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
        {keep === undefined ? null : (
          <>
            <ContextMenuItem data-console-keep onClick={() => keep({ one, kept: !kept })}>
              {kept ? <BookmarkX /> : <Bookmark />}
              {kept ? "Stop keeping at hand" : "Keep at hand"}
            </ContextMenuItem>
            {one.tab === null ? <ContextMenuSeparator /> : null}
          </>
        )}
        {menu}
      </ContextMenuContent>
    </ContextMenu>
  );
}

const tabTitle = (tab: ShownTab) => tab.title || tab.url || `Tab ${tab.tab}`;

function TabRow({
  place,
  session,
  tab,
  data,
}: {
  place: string;
  session: Session;
  tab: ShownTab;
  data?: Record<`data-${string}`, string>;
}) {
  const actions = useTabActions(session);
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
        actions.may ? (
          <RowButton
            label="Close tab"
            always={place !== "kept"}
            quiet={place !== "kept"}
            onClick={() => actions.close(tab.tab)}
          >
            <X />
          </RowButton>
        ) : null
      }
      menu={
        actions.may ? (
          <ContextMenuItem onClick={() => actions.close(tab.tab)}>
            <X />
            Close tab
          </ContextMenuItem>
        ) : null
      }
    />
  );
}

/** The tabs of a session as its node tells of them, which takes no connection to it. */
function SessionTabs({ place, session }: { place: string; session: Session }) {
  const { strip } = useSessionPicture(session, useSidebarVisible());
  return strip.map((tab) => <TabRow key={tab.tab} place={place} session={session} tab={tab} />);
}

/**
 * The tabs below a session. Of the one that is open, `live`, its workbench lists them here
 * itself; until it is connected they are as its node tells, so that they do not go and
 * come back.
 */
function Branch({ place, session, live }: { place: string; session: Session; live: boolean }) {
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

/** Whether a session kept at hand has its tabs unfolded there, as the one that is open has. */
const useKeptOpened = (session: Session, active: boolean) =>
  useOpened(`kept:${session.id}`, active);

/** What a session's row offers besides keeping it at hand, and the dialogs that leads to. */
function useRowActions(session: Session, active: boolean) {
  const navigate = useNavigate();
  const { actions, dialogs } = useSessionActions(session, () => {
    if (active) {
      void navigate({ to: "/-/sessions" });
    }
  });
  const menu = (
    <SessionContextItems actions={actions.filter(({ key }) => !active || key !== "open")} />
  );
  return { menu, dialogs };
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
function SessionBranch({ session, active }: { session: Session; active: boolean }) {
  const side = useTabsOnSide();
  const kept = (useAtHandQuery().data ?? []).some(
    (one) => one.sessionId === session.id && one.tab === null,
  );
  // One that is kept at hand unfolds there, and here only as it is asked to.
  const above = useKeptOpened(session, active);
  const here = useOpened(`session:${session.id}`, active && !kept);
  const { open, setOpen } = here;
  const { unfold } = kept ? above : here;
  const { menu, dialogs } = useRowActions(session, active);
  const label = session.label ?? "Unnamed session";
  return (
    <li>
      <Row
        place="tree"
        one={{ sessionId: session.id, tab: null }}
        session={session}
        active={active}
        dimmed={!runs(session)}
        data={{ "data-console-tree-session": session.id }}
        menu={menu}
        // The one that is open is there already: pressed again it folds, as a branch does.
        onOpen={() => (active ? setOpen(!open) : unfold())}
        before={side ? <Fold label={label} open={open} onFold={() => setOpen(!open)} /> : undefined}
        icon={<Dot session={session} />}
        label={label}
        after={<NewTab session={session} active={active} onOpen={unfold} />}
      />
      <Unfolding grows open={side && open}>
        <Branch place="tree" session={session} live={active && !(kept && above.open)} />
      </Unfolding>
      {dialogs}
    </li>
  );
}

/** Those that run first, the starred before the others, and by name. */
const inOrder = (one: Session, other: Session) =>
  Number(runs(other)) - Number(runs(one)) ||
  (one.starPosition ?? Number.POSITIVE_INFINITY) -
    (other.starPosition ?? Number.POSITIVE_INFINITY) ||
  (one.label ?? "\uffff").localeCompare(other.label ?? "\uffff") ||
  one.id.localeCompare(other.id);

function WorkspaceBranch({
  id,
  name,
  sessions,
  activeId,
}: {
  id: string;
  name: string;
  sessions: ReadonlyArray<Session>;
  activeId: string | undefined;
}) {
  const { open, setOpen } = useOpened(`workspace:${id}`, true);
  const [all, setAll] = useState(false);
  const ordered = sessions.toSorted((one, other) => {
    // Never comparing two infinities, whose difference is no number.
    const order = inOrder(one, other);
    return Number.isNaN(order)
      ? (one.label ?? "\uffff").localeCompare(other.label ?? "\uffff")
      : order;
  });
  const shown = ordered.filter(
    (session, index) => all || index < SHOWN_MOST || session.id === activeId,
  );
  return (
    <SidebarGroup data-console-tree-workspace={id} className="aperture:py-0">
      <SidebarGroupLabel
        className="aperture:h-7 aperture:gap-1 aperture:hover:text-sidebar-foreground aperture:pointer-coarse:h-10"
        render={<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} />}
      >
        <ChevronRight
          className={cn(
            "aperture:size-3.5! aperture:transition-transform",
            open && "aperture:rotate-90",
          )}
        />
        <span className="aperture:truncate">{name}</span>
        <span className="aperture:ml-auto aperture:tabular-nums aperture:opacity-60">
          {sessions.length}
        </span>
      </SidebarGroupLabel>
      <Unfolding open={open}>
        <SidebarGroupContent className="aperture:pb-2">
          <SidebarMenu className="aperture:gap-0.5">
            {shown.map((session) => (
              <SessionBranch key={session.id} session={session} active={session.id === activeId} />
            ))}
          </SidebarMenu>
          {all || shown.length === ordered.length ? null : (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="aperture:h-7 aperture:w-full aperture:rounded-md aperture:px-2 aperture:text-left aperture:text-xs aperture:text-sidebar-foreground/60 aperture:hover:bg-sidebar-accent"
            >
              Show {ordered.length - shown.length} more
            </button>
          )}
        </SidebarGroupContent>
      </Unfolding>
    </SidebarGroup>
  );
}

/** A session kept at hand, with its tabs below it as in the list. */
function KeptSession({ one, session, active }: { one: AtHand; session: Session; active: boolean }) {
  const side = useTabsOnSide();
  const { open, setOpen, unfold } = useKeptOpened(session, active);
  const { menu, dialogs } = useRowActions(session, active);
  const label = session.label ?? "Unnamed session";
  return (
    <>
      <Row
        place="kept"
        one={one}
        session={session}
        active={active}
        dimmed={!runs(session)}
        data={{ "data-console-at-hand-item": atHandKey(one) }}
        menu={menu}
        onOpen={() => (active ? setOpen(!open) : unfold())}
        before={side ? <Fold label={label} open={open} onFold={() => setOpen(!open)} /> : undefined}
        icon={<Dot session={session} />}
        label={label}
        after={<NewTab session={session} active={active} onOpen={unfold} />}
      />
      <Unfolding grows open={side && open}>
        <Branch place="kept-tabs" session={session} live={active} />
      </Unfolding>
      {dialogs}
    </>
  );
}

/** A tab kept at hand, for as long as it is open: one that closes is kept no longer. */
function KeptTab({ one, session }: { one: AtHand; session: Session }) {
  const { tabs, told } = useSessionPicture(session, useSidebarVisible());
  const keep = useKeepAtHand();
  const tab = tabs.find((other) => other.tab === one.tab);
  const running = session.observedState === "running";
  const isOpen = tab !== undefined;
  const wasOpen = useRef(false);
  const letGo = useEffectEvent(() => keep?.({ one, kept: false }));
  useEffect(() => {
    if (!running) {
      // What it rests with says nothing of what it runs with: one that resumes brings its
      // tabs back one by one.
      wasOpen.current = false;
    } else if (isOpen) {
      wasOpen.current = true;
    } else if (told && wasOpen.current) {
      letGo();
    }
  }, [running, isOpen, told]);
  return tab === undefined ? null : (
    <TabRow
      place="kept"
      session={session}
      tab={tab}
      data={{ "data-console-at-hand-item": atHandKey(one) }}
    />
  );
}

/** Where something dragged would go, drawn between the rows and moving none. */
const Line = ({ at }: { at: "above" | "below" }) => (
  <span
    aria-hidden
    data-console-at-hand-line
    className={cn(
      "aperture:pointer-events-none aperture:absolute aperture:inset-x-1 aperture:z-10 aperture:h-0.5 aperture:rounded-full aperture:bg-sidebar-primary",
      at === "above" ? "aperture:-top-0.5" : "aperture:-bottom-0.5",
    )}
  />
);

function KeptAtHand({
  sessions,
  activeId,
}: {
  sessions: ReadonlyArray<Session>;
  activeId: string | undefined;
}) {
  const kept = useAtHandQuery(useSidebarVisible()).data ?? [];
  const dropping = useDropping();
  const shown = kept.flatMap((one) => {
    const session = sessions.find((other) => other.id === one.sessionId);
    return session === undefined ? [] : [{ one, session, key: atHandKey(one) }];
  });
  const empty = shown.length === 0;
  const last = shown.length - 1;
  const mayKeep = useKeepAtHand() !== undefined;
  if (empty) {
    // Only while something is dragged, and over the name of the first workspace: what is
    // dragged is not to have the ground move under it.
    return mayKeep && dropping !== undefined ? (
      <div className="aperture:sticky aperture:top-0 aperture:z-20 aperture:h-0">
        <div className="aperture:absolute aperture:inset-x-0 aperture:top-0 aperture:bg-sidebar aperture:px-2 aperture:py-0.5">
          <p
            data-console-at-hand
            className={cn(
              "aperture:flex aperture:h-7 aperture:items-center aperture:justify-center aperture:gap-1.5 aperture:rounded-md aperture:border aperture:border-dashed aperture:border-sidebar-foreground/50 aperture:text-xs aperture:text-sidebar-foreground",
              dropping.before === null && "aperture:border-solid aperture:bg-sidebar-accent",
            )}
          >
            <Bookmark className="aperture:size-3" />
            Drop here to keep at hand
          </p>
        </div>
      </div>
    ) : null;
  }
  return (
    // At the top, and in reach there as the list scrolls.
    <SidebarGroup
      role="group"
      aria-label="Kept at hand"
      className={cn(
        "aperture:sticky aperture:top-0 aperture:z-20 aperture:border-b aperture:border-sidebar-border aperture:bg-sidebar aperture:py-1",
        dropping !== undefined && "aperture:bg-sidebar-accent",
      )}
    >
      <SidebarGroupContent
        data-console-at-hand
        className="aperture:max-h-[40svh] aperture:overflow-y-auto aperture:py-0.5"
      >
        <SidebarMenu className="aperture:gap-0.5">
          {shown.map(({ one, session, key }, index) => (
            <li key={key} className="aperture:relative">
              {dropping?.before === key ? <Line at="above" /> : null}
              {dropping?.before === null && index === last ? <Line at="below" /> : null}
              {one.tab === null ? (
                <KeptSession one={one} session={session} active={session.id === activeId} />
              ) : (
                <KeptTab one={one} session={session} />
              )}
            </li>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** What a session or a tab shows, beside the sidebar. */
function Preview({ session, tab }: Previewed) {
  const shown = useSessionPicture(session);
  const target = tab === null ? shown.target : shown.tabs.find((one) => one.tab === tab);
  return (
    <HoverCardContent
      data-console-tree-preview
      side="right"
      align="start"
      sideOffset={12}
      collisionPadding={16}
      positionerClassName="aperture:pointer-events-none"
      className="aperture:flex aperture:w-80 aperture:max-w-[calc(100vw-2rem)] aperture:flex-col aperture:gap-1.5 aperture:p-2 aperture:transition-opacity aperture:duration-150 aperture:data-ending-style:opacity-0 aperture:data-starting-style:opacity-0"
    >
      <div className="aperture:aspect-video aperture:w-full aperture:overflow-hidden aperture:rounded-md aperture:bg-muted">
        <SessionPicture source={tab === null ? shown.source : target?.picture} />
      </div>
      <span className="aperture:truncate aperture:text-xs aperture:font-medium">
        {target === undefined ? (session.label ?? "Unnamed session") : tabTitle(target)}
      </span>
      <span className="aperture:truncate aperture:font-mono aperture:text-xs aperture:text-muted-foreground">
        {target?.url}
      </span>
      <span className="aperture:truncate aperture:text-xs aperture:text-muted-foreground">
        {session.label ?? "Unnamed session"}
        {shown.tabs.length > 1 ? ` · ${shown.tabs.length} tabs` : ""}
      </span>
    </HoverCardContent>
  );
}

/**
 * All the sessions there are to go to, by workspace, with their tabs while those are on the
 * side; and above them what is kept at hand, of any workspace, which anything here is
 * dragged into.
 */
export function SessionTree({ pathname }: { pathname: string }) {
  const visible = useSidebarVisible();
  const sessions = useSessionsQuery(visible).data ?? [];
  const workspaces = useWorkspacesQuery().data ?? [];
  const keep = useKeepAtHand();
  const [previews] = useState(() => createHoverCardHandle<Previewed>());
  const [dragging, setDragging] = useState(false);
  const suppressClick = useRef(false);
  const activeId = /^\/-\/sessions\/([^/]+)$/u.exec(pathname)?.[1];
  const branches = [
    { id: PERSONAL, name: "Personal", of: null },
    ...workspaces
      .filter((workspace) => workspace.role !== null)
      .map(({ id, name }) => ({ id, name, of: id })),
  ].flatMap((branch) => {
    const own = sessions.filter((session) => session.workspaceId === branch.of);
    return own.length === 0 ? [] : [{ ...branch, sessions: own }];
  });

  return (
    <Previews.Provider value={previews}>
      <DragDropProvider
        sensors={keep === undefined ? NO_SENSORS : SENSORS}
        onDragStart={() => {
          suppressClick.current = true;
          setDragging(true);
          previews.close();
        }}
        onDragMove={(event) => {
          const { source, position } = event.operation;
          if (source !== null) {
            dragAt(source.data.one as AtHand, event.to ?? position.current);
          }
        }}
        onDragEnd={(event) => {
          setDragging(false);
          requestAnimationFrame(() => {
            suppressClick.current = false;
          });
          const { source, position } = event.operation;
          if (source === null) {
            return;
          }
          const one = source.data.one as AtHand;
          if (event.canceled) {
            dragAt(one, undefined);
            return;
          }
          const before = dropAt(one, position.current);
          if (before !== undefined) {
            keep?.({ one, kept: true, before });
          }
        }}
      >
        <div
          data-console-session-tree
          className="aperture:group-data-[collapsible=icon]:hidden"
          onClickCapture={(event) => {
            if (suppressClick.current) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          <KeptAtHand sessions={sessions} activeId={activeId} />
          <div aria-hidden className="aperture:h-1" />
          {branches.map((branch) => (
            <WorkspaceBranch
              key={branch.id}
              id={branch.id}
              name={branch.name}
              sessions={branch.sessions}
              activeId={activeId}
            />
          ))}
        </div>
      </DragDropProvider>
      <HoverCard handle={previews}>
        {({ payload }) =>
          dragging || payload === undefined ? null : (
            <Preview key={`${payload.session.id}/${payload.tab}`} {...payload} />
          )
        }
      </HoverCard>
    </Previews.Provider>
  );
}
