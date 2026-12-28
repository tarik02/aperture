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
import { ChevronRight } from "lucide-react";
import { useRef, useState } from "react";
import { Unfolding } from "#/components/unfolding.tsx";
import { useIsKept } from "#/features/at-hand/at-hand.queries.ts";
import { useKept } from "#/features/at-hand/keep-by-dragging.tsx";
import { KeptAtHand, useKeptOpened } from "#/features/at-hand/kept-at-hand.tsx";
import { SessionPicture, useSessionPicture } from "#/features/session/session-picture.tsx";
import {
  type Previewed,
  Previews,
  runs,
  sessionName,
  SessionRow,
  tabTitle,
  useOpened,
} from "#/features/session/session-tree-row.tsx";
import { type Session, useSessionsQuery } from "#/features/session/session.queries.ts";
import { useWorkspacesQuery } from "#/features/workspace/workspace.queries.ts";

/** How many sessions a workspace shows before the rest is asked for. */
const SHOWN_MOST = 8;
const PERSONAL = "personal";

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
