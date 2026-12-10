import { Button } from "@aperture-browser/ui/components/button";
import { ButtonGroup } from "@aperture-browser/ui/components/button-group";
import { Input } from "@aperture-browser/ui/components/input";
import { ScrollArea } from "@aperture-browser/ui/components/scroll-area";
import { Separator } from "@aperture-browser/ui/components/separator";
import { cn } from "@aperture-browser/ui/utils";
import { ToggleGroup, ToggleGroupItem } from "@aperture-browser/ui/components/toggle-group";
import {
  AppWindow,
  ChevronDown,
  Layers,
  LayoutGrid,
  Pause,
  Play,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { filter, Filters } from "#/components/filter-menu.tsx";
import { ConfirmDialog } from "#/components/confirm-dialog.tsx";
import { PageHeaderActions } from "#/components/page-header-actions.tsx";
import { useAccess } from "#/features/auth/access.ts";
import { SessionCreateDialog } from "#/features/session/session-create-dialog.tsx";
import { SessionCard, TabCard } from "#/features/session/session-card.tsx";
import {
  SessionActionsMenu,
  SessionContextMenu,
  useSessionActions,
} from "#/features/session/session-actions-menu.tsx";
import { useSessionPicture } from "#/features/session/session-picture.tsx";
import { SessionStatusBadge } from "#/features/session/session-status-badge.tsx";
import {
  useBulkSessionActionMutation,
  useOpenNewSession,
  useStarSession,
} from "#/features/session/session.mutations.ts";
import {
  type Placing,
  placed,
  SessionDragProvider,
  SessionDropZone,
  DragHandle,
  SessionSlot,
  useCardsMoving,
  useSessionDrag,
  useSessionPlacing,
} from "#/features/session/starred-sessions.tsx";
import { type Session, useSessionsQuery } from "#/features/session/session.queries.ts";
import { OnlookedNote } from "#/features/workspace/onlooked-note.tsx";
import {
  useIsHere,
  useOnlooks,
  useSelectedWorkspace,
  WHOSE,
  type Whose,
} from "#/features/workspace/workspace.queries.ts";
import { CARD_GRID, CardsSkeleton } from "#/components/list-skeleton.tsx";
import { told } from "#/lib/api.ts";
import { useListSearch, useSearchText } from "#/lib/list-search.ts";
import { useStoredChoice } from "#/lib/stored-choice.ts";
import { useLast } from "#/lib/use-last.ts";
import { ListEmpty, ListNoMatch } from "#/components/list-empty.tsx";

/** What the list is narrowed and ordered by, as the page's address keeps it. */
export const SESSIONS_SEARCH = {
  q: "text",
  status: ["all", "active", "suspended", "failed"],
  sort: ["created", "label"],
  whose: ["mine", "everyone"],
} as const;

const VIEWS = [
  { value: "sessions", label: "Sessions", icon: LayoutGrid },
  { value: "tabs", label: "Tabs", icon: Layers },
] as const;

const STATUSES = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
  { value: "failed", label: "Failed" },
] as const;
type Status = (typeof STATUSES)[number]["value"];

const ORDERS = [
  { value: "created", label: "Newest" },
  { value: "label", label: "Label" },
] as const;
type Order = (typeof ORDERS)[number]["value"];

const STATUS: Record<Status, (session: Session) => boolean> = {
  all: () => true,
  active: (session) =>
    ["running", "starting", "restoring", "suspending"].includes(session.observedState),
  suspended: (session) => session.observedState === "suspended",
  failed: (session) =>
    session.observedState === "failed" ||
    session.observedState === "gone" ||
    session.unreachableSince !== null,
};

/** Whether a session is one that is sought: by its label, its id, its snapshot or its tags. */
const matches = (session: Session, sought: string) =>
  [
    session.id,
    session.label ?? "",
    session.snapshotId ?? "",
    ...Object.entries(session.tags).flat(),
  ].some((text) => text.toLowerCase().includes(sought));

/** The starred before the others, in their own order; the others as they are asked. */
const starredFirst = (one: Session, other: Session) => {
  if (one.starPosition === null || other.starPosition === null) {
    return (one.starPosition === null ? 1 : 0) - (other.starPosition === null ? 1 : 0);
  }
  // Of no workspace, each account's own are starred in an order of their own, which an
  // admin is shown one after the other.
  if (one.workspaceId === null && one.accountId !== other.accountId) {
    return (one.accountId ?? "") < (other.accountId ?? "") ? -1 : 1;
  }
  // Two at one place, as one restored may be, as the control plane has them.
  return one.starPosition - other.starPosition || (one.id < other.id ? -1 : 1);
};

/** Where a session is dropped to be starred, while none is. */
function StarHere({ workspaced }: { workspaced: boolean }) {
  return (
    <div className="aperture:flex aperture:h-24 aperture:items-center aperture:justify-center aperture:rounded-xl aperture:border-2 aperture:border-dashed aperture:border-foreground/15 aperture:text-sm aperture:text-muted-foreground">
      {workspaced ? "Drop here to star it for everyone in the workspace" : "Drop here to star it"}
    </div>
  );
}

/** A heading over a part of the grid. */
function GridHeading({ children }: { children: ReactNode }) {
  return (
    <h2 className="aperture:flex aperture:items-center aperture:gap-1.5 aperture:px-1 aperture:pb-2 aperture:text-sm aperture:font-medium aperture:text-muted-foreground aperture:[&>svg]:size-4">
      {children}
    </h2>
  );
}

/** How wide the picture of a tab of the tabs' view is asked for: twice as wide as it is shown. */
const TAB_WIDTH = 360;

/** Whether a tab is one that is sought: by its page's title or address. */
const tabMatches = (tab: { title: string; url: string }, sought: string) =>
  [tab.title, tab.url].some((text) => text.toLowerCase().includes(sought));

/**
 * A session as a row: what it is, then its tabs side by side as high as the row, those
 * that are sought, all of them where the session itself is. Nothing where none is.
 */
function SessionTabs({
  session,
  sought,
  draggable,
  dragging,
}: {
  session: Session;
  sought: string;
  /** It is dragged to be starred, moved among the starred, or unstarred. */
  draggable: boolean;
  /** It is being dragged: an empty row stands where it would go, in its place. */
  dragging: boolean;
}) {
  const { tabs } = useSessionPicture(session, TAB_WIDTH);
  const { actions, dialogs } = useSessionActions(session);
  const shown =
    sought === "" || matches(session, sought)
      ? tabs
      : tabs.filter((tab) => tabMatches(tab, sought));
  const row = useRef<HTMLElement>(null);
  // Once there is a row: there is none until its tabs are known.
  useSessionDrag(row, session.id, draggable && shown.length > 0);
  if (shown.length === 0) {
    return null;
  }
  const name = session.label ?? session.id;
  return (
    <SessionSlot session={session} dragging={dragging}>
      <SessionContextMenu actions={actions}>
        <section
          ref={row}
          data-console-session-tabs-group={session.id}
          data-console-drag-face
          aria-label={name}
          className={cn(
            "aperture:flex aperture:h-28 aperture:overflow-hidden aperture:rounded-xl aperture:bg-card aperture:text-card-foreground aperture:ring-1 aperture:ring-foreground/10 aperture:max-md:h-auto aperture:max-md:flex-col",
            // Kept, with its pictures, for when it is dropped.
            dragging && "aperture:invisible",
          )}
        >
          <div className="aperture:flex aperture:w-48 aperture:shrink-0 aperture:flex-col aperture:gap-1 aperture:border-r aperture:border-foreground/10 aperture:py-1.5 aperture:pr-1 aperture:pl-3 aperture:max-md:w-auto aperture:max-md:border-r-0 aperture:max-md:border-b">
            <div className="aperture:-ml-2 aperture:flex aperture:items-center aperture:gap-0.5">
              {draggable ? <DragHandle /> : null}
              <h2 className="aperture:min-w-0 aperture:flex-1 aperture:text-sm aperture:font-medium">
                <Link
                  to="/-/sessions/$sessionId"
                  params={{ sessionId: session.id }}
                  title={name}
                  // The row is dragged, and not the link in it.
                  draggable={false}
                  className="aperture:block aperture:truncate aperture:hover:underline"
                >
                  {name}
                </Link>
              </h2>
              <SessionActionsMenu actions={actions} />
            </div>
            <div className="aperture:flex aperture:flex-wrap aperture:items-center aperture:gap-2">
              <SessionStatusBadge session={session} />
              <span className="aperture:text-xs aperture:text-muted-foreground">
                {tabs.length === 1 ? "1 tab" : `${tabs.length} tabs`}
              </span>
            </div>
            <span className="aperture:mt-auto aperture:truncate aperture:font-mono aperture:text-[0.7rem] aperture:text-muted-foreground/80 aperture:max-md:hidden">
              {session.id}
            </span>
          </div>
          {/* One row however many there are: the page scrolls by sessions, a row by tabs. */}
          <ul className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:snap-x aperture:divide-x aperture:divide-foreground/10 aperture:overflow-x-auto aperture:[scrollbar-width:thin] aperture:max-md:h-24 aperture:max-md:flex-none">
            {shown.map((tab) => (
              <li key={tab.tab} className="aperture:h-full aperture:shrink-0 aperture:snap-start">
                <TabCard session={session} tab={tab} />
              </li>
            ))}
          </ul>
        </section>
      </SessionContextMenu>
      {dialogs}
    </SessionSlot>
  );
}

/** An account's sessions, wherever they run. */
export function SessionsPage() {
  const sessions = useSessionsQuery();
  const openNew = useOpenNewSession();
  const suspend = useBulkSessionActionMutation("suspend");
  const resume = useBulkSessionActionMutation("resume");
  const remove = useBulkSessionActionMutation("delete");
  const star = useStarSession();
  const workspace = useSelectedWorkspace();
  const access = useAccess();
  const onlooks = useOnlooks()(workspace?.id ?? null);
  const writes = access.may("sessions:write") && !onlooks;
  const [{ q, status, sort: order, whose }, setList] = useListSearch(SESSIONS_SEARCH);
  const isHere = useIsHere(whose);
  /** Whether whose sessions of no workspace are shown is chosen: an admin's to choose. */
  const choosesWhose = workspace === null && access.may("admin");
  const [view, setView] = useStoredChoice(
    "aperture.console.sessions-view",
    VIEWS.map((one) => one.value),
    "sessions",
  );
  const [search, setSearch] = useSearchText(q, (text) => setList({ q: text }));
  const setStatus = (next: Status) => setList({ status: next });
  const setOrder = (next: Order) => setList({ sort: next });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** How many sessions are asked to be deleted, while that is asked. */
  const [confirming, setConfirming] = useState<number>();
  const deleted = useLast(confirming);
  const [creating, setCreating] = useState(false);
  /** Whether the field to search by is open, where it is not always there. */
  const [searching, setSearching] = useState(q !== "");
  const searchInput = useRef<HTMLInputElement>(null);
  /** Where a range that Shift extends starts. */
  const anchor = useRef<string>(undefined);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  useCardsMoving(grid, view);

  const sought = search.trim().toLowerCase();
  const owned = (sessions.data ?? []).filter(isHere);
  /** How the sessions that are not starred are ordered, as it is asked. */
  const byOrder = (one: Session, other: Session) =>
    order === "label"
      ? (one.label ?? one.id).localeCompare(other.label ?? other.id)
      : other.createdAt.epochMilliseconds - one.createdAt.epochMilliseconds;
  const ordered = owned
    .filter((session) => STATUS[status](session))
    .toSorted((one, other) => starredFirst(one, other) || byOrder(one, other));
  const shown = ordered.filter((session) => sought === "" || matches(session, sought));
  /**
   * The starred a session is ordered among, shown or not, in their order: all those here,
   * or where they are of no workspace, those of its account.
   */
  const starredWith = (id: string) => {
    const accountId = owned.find((session) => session.id === id)?.accountId;
    return owned
      .filter(
        (session) =>
          session.starPosition !== null &&
          (session.workspaceId !== null || session.accountId === accountId),
      )
      .toSorted(starredFirst)
      .map((session) => session.id);
  };
  const place = (placing: Placing, wasStarred: boolean) => {
    if (placing.into === "unstarred") {
      if (wasStarred) {
        star({ id: placing.id, starred: false });
      }
      return wasStarred;
    }
    const starredHere = starredWith(placing.id);
    if (wasStarred && starredHere.indexOf(placing.id) === placing.at) {
      return false;
    }
    const others = starredHere.filter((one) => one !== placing.id);
    star({ id: placing.id, starred: true, before: others[placing.at] ?? null });
    return true;
  };
  const drag = useSessionPlacing({
    list: grid,
    axis: view === "tabs" ? "y" : "x",
    starredWith,
    sessions: sessions.data,
    scroller,
    onPlace: place,
  });
  const { placing, dragged } = drag;
  // A session that is dragged is shown where it would go.
  const { starred, unstarred } = placed(
    shown.filter((session) => session.starPosition !== null),
    shown.filter((session) => session.starPosition === null),
    owned,
    placing,
    byOrder,
    starredWith,
  );
  // The same, as rows of tabs: of all that are shown, as a row is shown by the tabs sought.
  const rows = placed(
    ordered.filter((session) => session.starPosition !== null),
    ordered.filter((session) => session.starPosition === null),
    owned,
    placing,
    byOrder,
    starredWith,
  );
  const row = (session: Session) => (
    <SessionTabs
      key={session.id}
      session={session}
      sought={sought}
      draggable={writes}
      dragging={session.id === dragged}
    />
  );
  const card = (session: Session) => (
    <SessionSlot key={session.id} session={session} dragging={session.id === dragged}>
      <SessionCard
        session={session}
        selected={selected.has(session.id)}
        // What is done with the selected is all a change to them.
        onSelect={writes ? (on, range) => select(session.id, on, range) : undefined}
        draggable={writes}
        dragging={session.id === dragged}
      />
    </SessionSlot>
  );
  // What is selected and no longer shown is not acted on.
  const chosen = (view === "tabs" ? [] : shown)
    .filter((session) => selected.has(session.id))
    .map((session) => session.id);

  useHotkey("Mod+F", () => searchInput.current?.focus());
  // A dialog or menu open over the list has Escape too; the selection goes all the same.
  useHotkey("Escape", () => setSelected(new Set()), {
    preventDefault: false,
    stopPropagation: false,
    conflictBehavior: "allow",
  });

  const select = (id: string, on: boolean, range: boolean) => {
    const next = new Set(selected);
    const from = shown.findIndex((session) => session.id === anchor.current);
    const to = shown.findIndex((session) => session.id === id);
    const ids =
      range && from !== -1
        ? shown.slice(Math.min(from, to), Math.max(from, to) + 1).map((session) => session.id)
        : [id];
    for (const one of ids) {
      if (on) {
        next.add(one);
      } else {
        next.delete(one);
      }
    }
    anchor.current = id;
    setSelected(next);
  };

  const makes = access.makesSessionsIn(workspace?.id ?? null) && !onlooks;
  const openPlain = () => void openNew(workspace === null ? {} : { workspaceId: workspace.id });
  const narrowed = sought !== "" || status !== "all";
  const clearFilters = () => {
    setSearch("");
    setSearching(false);
    setList({ q: "", status: "all" });
  };

  const busy = suspend.isPending || resume.isPending || remove.isPending;
  const clear = { onSettled: () => setSelected(new Set()) };

  return (
    <div className="aperture:relative aperture:flex aperture:h-full aperture:flex-col">
      <PageHeaderActions>
        <Input
          ref={searchInput}
          type="search"
          aria-label={view === "tabs" ? "Search tabs" : "Search sessions"}
          placeholder={view === "tabs" ? "Search tabs" : "Search sessions"}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="aperture:h-8 aperture:max-w-56 aperture:max-sm:hidden"
        />
        {/* A phone's title bar has no room for the field: it opens below the bar. */}
        <Button
          size="icon-sm"
          variant={searching || sought !== "" ? "secondary" : "ghost"}
          aria-label="Search sessions"
          aria-expanded={searching}
          data-console-search-open
          className="aperture:sm:hidden"
          onClick={() => setSearching(!searching)}
        >
          <Search />
        </Button>
        <ToggleGroup
          aria-label="What the grid shows"
          variant="outline"
          size="sm"
          spacing={0}
          value={[view]}
          // One of the two is always chosen: pressing the chosen one leaves it so.
          onValueChange={([next]) =>
            setView(VIEWS.find((one) => one.value === next)?.value ?? view)
          }
        >
          {VIEWS.map((one) => (
            <ToggleGroupItem
              key={one.value}
              value={one.value}
              aria-label={one.label}
              data-console-sessions-view={one.value}
            >
              <one.icon />
              <span className="aperture:max-md:sr-only">{one.label}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Filters
          filters={[
            filter({ label: "Status", value: status, options: STATUSES, onChange: setStatus }),
            filter({ label: "Sort", value: order, options: ORDERS, onChange: setOrder }),
            ...(choosesWhose
              ? [
                  filter({
                    label: "Whose",
                    value: whose,
                    options: WHOSE,
                    onChange: (next: Whose) => setList({ whose: next }),
                  }),
                ]
              : []),
          ]}
        />
        {makes ? (
          <ButtonGroup>
            <Button data-console-create size="sm" aria-label="New session" onClick={openPlain}>
              <Plus />
              <span className="aperture:max-sm:hidden">New session</span>
            </Button>
            <Button
              data-console-create-custom
              size="icon-sm"
              aria-label="New session with options"
              className="aperture:border-l-primary-foreground/20!"
              onClick={() => setCreating(true)}
            >
              <ChevronDown />
            </Button>
          </ButtonGroup>
        ) : null}
      </PageHeaderActions>
      {searching ? (
        <div className="aperture:flex aperture:shrink-0 aperture:gap-1 aperture:border-b aperture:p-2 aperture:sm:hidden">
          <Input
            type="search"
            aria-label="Search sessions"
            placeholder="Search sessions"
            autoFocus
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close the search"
            onClick={() => {
              setSearch("");
              setSearching(false);
            }}
          >
            <X />
          </Button>
        </div>
      ) : null}
      <SessionDragProvider state={drag}>
        <ScrollArea
          viewportRef={scroller}
          className="aperture:min-h-0 aperture:flex-1"
          viewportClassName="aperture:flex aperture:flex-col"
        >
          <div className="aperture:flex aperture:flex-1 aperture:flex-col aperture:gap-4 aperture:p-4 aperture:max-sm:p-3">
            <OnlookedNote />
            {sessions.isError ? (
              <p role="alert" className="aperture:text-sm aperture:text-destructive">
                {told(sessions.error)}
              </p>
            ) : null}
            {sessions.isPending ? (
              <CardsSkeleton />
            ) : sessions.data !== undefined && (view === "tabs" ? ordered : shown).length === 0 ? (
              owned.length > 0 && narrowed ? (
                <ListNoMatch title="No session matches" onClear={clearFilters} />
              ) : (
                <ListEmpty icon={AppWindow} title="No sessions yet">
                  {makes ? (
                    <Button size="sm" onClick={openPlain}>
                      <Plus />
                      New session
                    </Button>
                  ) : null}
                </ListEmpty>
              )
            ) : view === "tabs" ? (
              <>
                <div
                  ref={grid}
                  data-console-tabs
                  className="aperture:peer aperture:flex aperture:flex-1 aperture:flex-col aperture:gap-4"
                >
                  {rows.starred.length > 0 || dragged !== undefined ? (
                    <SessionDropZone
                      data-console-starred=""
                      aria-label="Starred"
                      into="starred"
                      // A row is shown by the tabs sought: with none of them, nor is its part.
                      className={
                        dragged === undefined
                          ? "aperture:not-has-[[data-console-session-slot]]:hidden"
                          : undefined
                      }
                    >
                      <GridHeading>
                        <Star />
                        Starred
                      </GridHeading>
                      {rows.starred.length === 0 ? (
                        <StarHere workspaced={workspace !== null} />
                      ) : (
                        <div className="aperture:grid aperture:grid-cols-[minmax(0,1fr)] aperture:gap-2">
                          {rows.starred.map(row)}
                        </div>
                      )}
                    </SessionDropZone>
                  ) : null}
                  {rows.unstarred.length > 0 || dragged !== undefined ? (
                    <SessionDropZone
                      data-console-unstarred=""
                      aria-label="Sessions"
                      into="unstarred"
                      // Down to the foot of the page: dropped low, it is dropped here.
                      className="aperture:min-h-40 aperture:flex-1"
                    >
                      {rows.starred.length > 0 || dragged !== undefined ? (
                        <GridHeading>Sessions</GridHeading>
                      ) : null}
                      <div className="aperture:grid aperture:grid-cols-[minmax(0,1fr)] aperture:gap-2">
                        {rows.unstarred.map(row)}
                      </div>
                    </SessionDropZone>
                  ) : null}
                </div>
                {sought !== "" ? (
                  <div className="aperture:peer-has-[[data-console-session-tabs-group]]:hidden">
                    <ListNoMatch title="No matching tabs" onClear={clearFilters} />
                  </div>
                ) : null}
              </>
            ) : (
              <div
                ref={grid}
                className="aperture:flex aperture:flex-1 aperture:flex-col aperture:gap-4"
              >
                {starred.length > 0 || dragged !== undefined ? (
                  <SessionDropZone data-console-starred="" aria-label="Starred" into="starred">
                    <GridHeading>
                      <Star />
                      Starred
                    </GridHeading>
                    {starred.length === 0 ? (
                      <StarHere workspaced={workspace !== null} />
                    ) : (
                      <div className={CARD_GRID}>{starred.map(card)}</div>
                    )}
                  </SessionDropZone>
                ) : null}
                {unstarred.length > 0 || dragged !== undefined ? (
                  <SessionDropZone
                    data-console-unstarred=""
                    aria-label="Sessions"
                    into="unstarred"
                    // Down to the foot of the page: dropped low, it is dropped here.
                    className="aperture:min-h-40 aperture:flex-1"
                  >
                    {starred.length > 0 || dragged !== undefined ? (
                      <GridHeading>Sessions</GridHeading>
                    ) : null}
                    <div className={CARD_GRID}>{unstarred.map(card)}</div>
                  </SessionDropZone>
                ) : null}
              </div>
            )}
          </div>
        </ScrollArea>
      </SessionDragProvider>
      {chosen.length > 0 ? (
        // Over the middle of the page, whatever the sidebar takes of the window, and at
        // hand however far the sessions are scrolled.
        <div className="aperture:pointer-events-none aperture:absolute aperture:inset-x-3 aperture:bottom-5 aperture:z-40 aperture:flex aperture:justify-center">
          <div
            data-console-bulk
            role="toolbar"
            aria-label="Selected sessions"
            className="aperture:pointer-events-auto aperture:flex aperture:min-h-9 aperture:max-w-full aperture:animate-in aperture:items-center aperture:gap-2 aperture:rounded-lg aperture:bg-popover aperture:px-2 aperture:py-1 aperture:text-popover-foreground aperture:shadow-md aperture:ring-1 aperture:ring-foreground/10 aperture:duration-150 aperture:fade-in-0 aperture:slide-in-from-bottom-2"
          >
            <span className="aperture:pl-1 aperture:text-sm aperture:whitespace-nowrap aperture:text-muted-foreground">
              {chosen.length} selected
            </span>
            <Separator
              orientation="vertical"
              className="aperture:data-vertical:h-5 aperture:data-vertical:self-center"
            />
            <div className="aperture:flex aperture:items-center aperture:gap-1">
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => suspend.mutate(chosen, clear)}
              >
                <Pause />
                <span className="aperture:max-sm:sr-only">Suspend</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => resume.mutate(chosen, clear)}
              >
                <Play />
                <span className="aperture:max-sm:sr-only">Resume</span>
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => setConfirming(chosen.length)}
              >
                <Trash2 />
                <span className="aperture:max-sm:sr-only">Delete</span>
              </Button>
            </div>
            <Separator
              orientation="vertical"
              className="aperture:data-vertical:h-5 aperture:data-vertical:self-center"
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label="Clear selection"
              onClick={() => setSelected(new Set())}
            >
              <X />
              <span className="aperture:max-sm:sr-only">Clear</span>
            </Button>
          </div>
        </div>
      ) : null}
      <SessionCreateDialog open={creating} onOpenChange={setCreating} />
      <ConfirmDialog
        open={confirming !== undefined}
        title={deleted === 1 ? "Delete this session?" : `Delete ${deleted ?? 0} sessions?`}
        description="Their profiles and files are removed. Snapshots taken of them stay."
        confirmLabel="Delete"
        variant="destructive"
        pending={remove.isPending}
        onOpenChange={(open) => (open ? undefined : setConfirming(undefined))}
        onConfirm={() =>
          chosen.length === 0 || remove.isPending
            ? undefined
            : remove.mutate(chosen, {
                onSettled: () => {
                  setConfirming(undefined);
                  setSelected(new Set());
                },
              })
        }
      />
    </div>
  );
}
