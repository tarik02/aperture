import { useDragDropMonitor } from "@dnd-kit/react";
import {
  createHoverCardHandle,
  HoverCard,
  HoverCardContent,
} from "@aperture-browser/ui/components/hover-card";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  useSidebarVisible,
} from "@aperture-browser/ui/components/sidebar";
import { cn } from "@aperture-browser/ui/utils";
import { Bookmark, ChevronRight } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Unfolding } from "#/components/unfolding.tsx";
import {
  type AtHand,
  atHandKey,
  useIsKept,
  useKeepAtHand,
} from "#/features/at-hand/at-hand.queries.ts";
import { hasRoom, useHeld, useKept, usePlace } from "#/features/at-hand/keep-by-dragging.tsx";
import { SessionPicture, useSessionPicture } from "#/features/session/session-picture.tsx";
import {
  type Previewed,
  Previews,
  runs,
  sessionName,
  SessionRow,
  TabRow,
  tabTitle,
  useOpened,
} from "#/features/session/session-tree-row.tsx";
import { type Session, useSessionsQuery } from "#/features/session/session.queries.ts";
import { useWorkspacesQuery } from "#/features/workspace/workspace.queries.ts";

/** How many sessions a workspace shows before the rest is asked for. */
const SHOWN_MOST = 8;
const PERSONAL = "personal";

/** Whether a session kept at hand has its tabs unfolded there, as the one that is open has. */
const useKeptOpened = (session: Session, active: boolean) =>
  useOpened(`kept:${session.id}`, active);

/** A session in the list; one that is kept at hand unfolds there, and here only as it is asked to. */
function SessionBranch({ session, active }: { session: Session; active: boolean }) {
  const kept = useIsKept({ sessionId: session.id, tab: null });
  const above = useKeptOpened(session, active);
  const here = useOpened(`session:${session.id}`, active && !kept);
  return (
    <li>
      <SessionRow
        place="tree"
        session={session}
        active={active}
        opened={here}
        onOpen={(kept ? above : here).unfold}
        live={active && !(kept && above.open)}
        data={{ "data-console-tree-session": session.id }}
      />
    </li>
  );
}

/** Those that run first, the starred before the others, and by name. */
const inOrder = (one: Session, other: Session) =>
  Number(runs(other)) - Number(runs(one)) ||
  (one.starPosition ?? Number.MAX_SAFE_INTEGER) - (other.starPosition ?? Number.MAX_SAFE_INTEGER) ||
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
  const ordered = sessions.toSorted(inOrder);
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

function KeptSession({ one, session, active }: { one: AtHand; session: Session; active: boolean }) {
  const opened = useKeptOpened(session, active);
  return (
    <SessionRow
      place="kept"
      session={session}
      active={active}
      opened={opened}
      onOpen={opened.unfold}
      live={active}
      data={{ "data-console-at-hand-item": atHandKey(one) }}
    />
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

/** The upper or the lower half of what is kept, which something dragged is put before or after. */
function Half({ of, one, before }: { of: "upper" | "lower"; one: AtHand; before: AtHand | null }) {
  const { ref } = usePlace(`${atHandKey(one)}:${of}`, before);
  return (
    <span
      ref={ref}
      aria-hidden
      className={cn(
        "aperture:pointer-events-none aperture:absolute aperture:inset-x-0",
        of === "upper"
          ? "aperture:top-0 aperture:bottom-1/2"
          : "aperture:top-1/2 aperture:bottom-0",
      )}
    />
  );
}

/** An empty row before one, or at the end, while what is dragged would come there. */
function Gap({ before, open }: { before: AtHand | null; open: boolean }) {
  const { ref } = usePlace(`${before === null ? "end" : atHandKey(before)}:gap`, before);
  return (
    <Unfolding appears open={open}>
      <div
        ref={ref}
        data-console-at-hand-gap
        className="aperture:h-7.5 aperture:pointer-coarse:h-10.5"
      />
    </Unfolding>
  );
}

/**
 * Where the first thing is dragged to. It lies over the name of the first workspace: what is
 * dragged is not to have the ground move under it.
 */
function FirstPlace() {
  const { ref, isDropTarget } = usePlace("first", null);
  return (
    <div className="aperture:sticky aperture:top-0 aperture:z-20 aperture:h-0">
      <div className="aperture:absolute aperture:inset-x-0 aperture:top-0 aperture:bg-sidebar aperture:px-2 aperture:py-0.5">
        <p
          ref={ref}
          data-console-at-hand
          className={cn(
            "aperture:flex aperture:h-7 aperture:items-center aperture:justify-center aperture:gap-1.5 aperture:rounded-md aperture:border aperture:border-dashed aperture:border-sidebar-foreground/50 aperture:text-xs aperture:text-sidebar-foreground",
            isDropTarget && "aperture:border-solid aperture:bg-sidebar-accent",
          )}
        >
          <Bookmark className="aperture:size-3" />
          Drop here to keep at hand
        </p>
      </div>
    </div>
  );
}

type KeptOne = { readonly one: AtHand; readonly session: Session };
const keyOf = ({ one }: KeptOne) => atHandKey(one);

/** What is kept, and what was let go of just now in the place it had, until it folded away. */
function useFoldingAway(kept: ReadonlyArray<KeptOne>) {
  const [drawn, setDrawn] = useState(kept);
  const stays = new Set(kept.map(keyOf));
  const all = [...kept];
  for (const [index, item] of drawn.entries()) {
    if (!stays.has(keyOf(item))) {
      const before = drawn.slice(0, index).at(-1);
      const place = all.findIndex(
        (other) => before !== undefined && keyOf(other) === keyOf(before),
      );
      all.splice(place + 1, 0, item);
    }
  }
  if (all.map(keyOf).join() !== drawn.map(keyOf).join()) {
    setDrawn(all);
  }
  return {
    all,
    stays,
    folded: (item: KeptOne) =>
      setDrawn((now) => now.filter((other) => keyOf(other) !== keyOf(item))),
  };
}

function KeptItem({
  item: { one, session },
  next,
  opens,
  stays,
  appears,
  active,
  onFolded,
}: {
  item: KeptOne;
  /** What is after it, but for what is dragged. */
  next: AtHand | null;
  /** What is dragged would come before it. */
  opens: boolean;
  /** It is kept, and not let go of just now. */
  stays: boolean;
  appears: boolean;
  active: boolean;
  onFolded: () => void;
}) {
  // It leaves its place as it is dragged, and is drawn again where it is let go.
  const isDragging = useKept().held?.isDragging ?? false;
  const held = useHeld(one);
  const moves = held !== undefined && hasRoom(held);
  const isTaken = moves && isDragging;
  // Dragged by its row in the tree, it is still a place for that while it folds away here: the
  // empty row that is one then has yet to open.
  const takes = isDragging && stays && !held?.isKept;
  return (
    <li>
      {takes ? <Gap before={one} open={opens} /> : null}
      <div className="aperture:relative">
        {takes ? (
          <>
            <Half of="upper" one={one} before={held === undefined ? one : next} />
            <Half of="lower" one={one} before={next} />
          </>
        ) : null}
        <Unfolding
          open={stays && !isTaken}
          appears={appears}
          keeps={isTaken}
          grows={one.tab !== null}
          onFolded={onFolded}
          // Let go, it has the room at once that was empty for it, and grows from there.
          className={
            moves && !isDragging ? "aperture:min-h-7.5 aperture:pointer-coarse:min-h-10.5" : ""
          }
        >
          <div className="aperture:py-px">
            {one.tab === null ? (
              <KeptSession one={one} session={session} active={active && stays} />
            ) : (
              <KeptTab one={one} session={session} />
            )}
          </div>
        </Unfolding>
      </div>
    </li>
  );
}

function KeptList({
  kept,
  activeId,
}: {
  kept: ReadonlyArray<KeptOne>;
  activeId: string | undefined;
}) {
  const { held } = useKept();
  const [first] = useState(() => new Set(kept.map(keyOf)));
  const { all, stays, folded } = useFoldingAway(kept);
  const heldKey = held && atHandKey(held.one);
  const nextOf = (key: string) =>
    kept
      .slice(kept.findIndex((item) => keyOf(item) === key) + 1)
      .find((item) => keyOf(item) !== heldKey)?.one ?? null;
  // Taken from here, it comes back to where it was unless it is let go on another place.
  const back = held?.isKept ? nextOf(atHandKey(held.one)) : undefined;
  const before = held?.place === undefined ? back : held.place.before;
  return (
    <SidebarGroup
      role="group"
      aria-label="Kept at hand"
      className={cn(
        "aperture:border-b aperture:border-sidebar-border aperture:bg-sidebar aperture:py-1 aperture:transition-colors",
        held?.isDragging && "aperture:bg-sidebar-accent",
      )}
    >
      <SidebarGroupContent
        data-console-at-hand
        className="aperture:max-h-[40svh] aperture:overflow-y-auto aperture:py-px"
      >
        <SidebarMenu>
          {all.map((item) => (
            <KeptItem
              key={keyOf(item)}
              item={item}
              next={nextOf(keyOf(item))}
              opens={before != null && atHandKey(before) === keyOf(item)}
              stays={stays.has(keyOf(item))}
              appears={!first.has(keyOf(item))}
              active={item.session.id === activeId}
              onFolded={() => folded(item)}
            />
          ))}
          {held?.isDragging ? (
            <li>
              <Gap before={null} open={before === null} />
            </li>
          ) : null}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function KeptAtHand({
  sessions,
  activeId,
}: {
  sessions: ReadonlyArray<Session>;
  activeId: string | undefined;
}) {
  const { kept: ones, held } = useKept();
  const kept = ones.flatMap((one) => {
    const session = sessions.find((other) => other.id === one.sessionId);
    return session === undefined ? [] : [{ one, session }];
  });
  return (
    <>
      {held?.isDragging && kept.length === 0 ? <FirstPlace /> : null}
      {/* At the top, and in reach there as the list scrolls. */}
      <Unfolding
        open={kept.length > 0}
        className="aperture:sticky aperture:top-0 aperture:z-20 aperture:shrink-0"
      >
        <KeptList kept={kept} activeId={activeId} />
      </Unfolding>
    </>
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
        {target === undefined ? sessionName(session) : tabTitle(target)}
      </span>
      <span className="aperture:truncate aperture:font-mono aperture:text-xs aperture:text-muted-foreground">
        {target?.url}
      </span>
      <span className="aperture:truncate aperture:text-xs aperture:text-muted-foreground">
        {sessionName(session)}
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
  const [previews] = useState(() => createHoverCardHandle<Previewed>());
  const { held } = useKept();
  const suppressClick = useRef(false);
  useDragDropMonitor({
    onDragStart: () => {
      suppressClick.current = true;
      previews.close();
    },
    onDragEnd: () => {
      requestAnimationFrame(() => {
        suppressClick.current = false;
      });
    },
  });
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
      <HoverCard handle={previews}>
        {({ payload }) =>
          held?.isDragging || payload === undefined ? null : (
            <Preview key={`${payload.session.id}/${payload.tab}`} {...payload} />
          )
        }
      </HoverCard>
    </Previews.Provider>
  );
}
