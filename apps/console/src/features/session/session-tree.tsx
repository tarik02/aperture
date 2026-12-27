import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { DragDropProvider } from "@dnd-kit/react";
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
  useAtHandQuery,
  useIsKept,
  useKeepAtHand,
} from "#/features/at-hand/at-hand.queries.ts";
import { dragAt, dropAt, useDropping } from "#/features/at-hand/dropping.ts";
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
  const kept = useAtHandQuery().data ?? [];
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
      <DragDropProvider<{ one: AtHand }>
        sensors={keep === undefined ? NO_SENSORS : SENSORS}
        onDragStart={() => {
          suppressClick.current = true;
          setDragging(true);
          previews.close();
        }}
        onDragMove={(event) => {
          const { source, position } = event.operation;
          if (source !== null) {
            dragAt(source.data.one, event.to ?? position.current);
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
          const { one } = source.data;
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
