import type { Session } from "@aperture-browser/session-client";
import {
  ApertureSession,
  type ApertureTheme,
  type WorkbenchContribution,
  type WorkbenchSlotProps,
} from "@aperture-browser/session-react";
import { Button } from "@aperture-browser/ui/components/button";
import { ContextMenuItem } from "@aperture-browser/ui/components/context-menu";
import { DropdownMenuItem } from "@aperture-browser/ui/components/dropdown-menu";
import { SidebarTrigger, useSidebar } from "@aperture-browser/ui/components/sidebar";
import { useFork } from "@aperture-browser/ui/hooks/use-effect";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import { Bookmark, BookmarkX, PanelLeft } from "lucide-react";
import { useTheme } from "next-themes";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type SessionAction,
  SessionActionsSubmenu,
  useSessionActions,
} from "#/features/session/session-actions-menu.tsx";
import { atHandKey, useAtHandQuery, useKeepAtHand } from "#/features/at-hand/at-hand.queries.ts";
import { dragAt, dropAt } from "#/features/at-hand/dropping.ts";
import { noteWatched, SideTabsElement } from "#/features/session/side-tabs.ts";
import { askAgain, useNewSession } from "#/features/session/new-sessions.ts";
import { useOfferCommands } from "#/features/command/page-commands.ts";
import { WorkbenchSkeleton } from "#/features/session/workbench-skeleton.tsx";
import { useDocumentTitle } from "#/lib/document-title.ts";
import { openedPicture } from "#/lib/view-transition.ts";
import { useSessionActionMutation } from "#/features/session/session.mutations.ts";
import {
  restedAt,
  type Session as SessionRecord,
  useSessionQuery,
} from "#/features/session/session.queries.ts";
import { NotAnsweringNote, TryNow } from "#/components/not-answering.tsx";
import { notAnswering, useUnanswered } from "#/lib/answering.ts";
import { told } from "#/lib/api.ts";
import { queryKeys } from "#/lib/query-keys.ts";
import { useMay } from "#/features/auth/access.ts";
import { useAccountQuery } from "#/features/auth/auth.queries.ts";
import { useOnlooks } from "#/features/workspace/workspace.queries.ts";

type StateProps = {
  children: React.ReactNode;
  note?: string;
  /** The session it is of, where there is one: what it showed last stands behind. */
  session?: SessionRecord | undefined;
  /** What is done about it, before the way back. */
  action?: React.ReactNode;
};

/** What a session showed last, behind what is said of it; nothing where it has no picture. */
function Backdrop({ source }: { source: string }) {
  const [missing, setMissing] = useState<string>();
  return missing === source ? null : (
    <img
      alt=""
      aria-hidden
      src={source}
      onError={() => setMissing(source)}
      className="aperture:absolute aperture:inset-0 aperture:size-full aperture:scale-105 aperture:object-cover aperture:object-top aperture:opacity-40 aperture:blur-md"
    />
  );
}

/** Why a session's workbench is not shown, in the workbench's place. */
function State({ children, note, session, action }: StateProps) {
  return (
    <main
      data-console-session-note={note ?? ""}
      className="aperture:relative aperture:flex aperture:min-h-0 aperture:flex-1 aperture:items-center aperture:justify-center aperture:overflow-hidden aperture:p-4"
    >
      {/* The way to the sidebar, which the workbench's title bar has and this has not. */}
      <SidebarTrigger
        data-console-sidebar-trigger
        className="aperture:absolute aperture:top-[max(0.5rem,env(safe-area-inset-top))] aperture:left-[max(0.5rem,env(safe-area-inset-left))] aperture:z-10"
      />
      {session === undefined || session.path === null ? null : (
        <Backdrop source={`${session.path}/preview.png?at=${restedAt(session)}`} />
      )}
      <section className="aperture:relative aperture:flex aperture:w-full aperture:max-w-sm aperture:flex-col aperture:items-center aperture:gap-4 aperture:rounded-xl aperture:border aperture:bg-card/90 aperture:p-6 aperture:text-center aperture:shadow-sm aperture:backdrop-blur">
        {session === undefined ? null : (
          <h1 className="aperture:max-w-full aperture:text-base aperture:font-semibold aperture:wrap-anywhere">
            {session.label ?? "Session"}
          </h1>
        )}
        <div className="aperture:flex aperture:flex-col aperture:items-center aperture:gap-2 aperture:text-sm aperture:text-muted-foreground">
          {children}
        </div>
        <div className="aperture:flex aperture:gap-2">
          {action}
          <Button variant="outline" render={<Link to="/-/sessions" />}>
            All sessions
          </Button>
        </div>
      </section>
    </main>
  );
}

declare global {
  interface Window {
    /** The session's client, for automation and tests. None while there is no connection. */
    apertureSession: Session | undefined;
  }
}

const expose = (session: Session | null) => {
  window.apertureSession = session ?? undefined;
};

/** What is done with the session that is open, for the workbench's own menu. */
const Actions = createContext<ReadonlyArray<SessionAction>>([]);

/** The session that is open, for what is done with its tabs; none where they are only looked at. */
const OpenSession = createContext<string | undefined>(undefined);

function KeepTabItem({ target }: WorkbenchSlotProps) {
  const sessionId = useContext(OpenSession);
  const kept = useAtHandQuery().data ?? [];
  const keep = useKeepAtHand();
  if (target === undefined || sessionId === undefined || keep === undefined) {
    return null;
  }
  const one = { sessionId, tab: target.tab };
  const has = kept.some((other) => atHandKey(other) === atHandKey(one));
  return (
    <ContextMenuItem data-console-keep onClick={() => keep({ one, kept: !has })}>
      {has ? <BookmarkX /> : <Bookmark />}
      {has ? "Stop keeping at hand" : "Keep at hand"}
    </ContextMenuItem>
  );
}

/** Tells on a tab that it is kept at hand. */
function KeptMark({ target }: WorkbenchSlotProps) {
  const sessionId = useContext(OpenSession);
  const kept = useAtHandQuery().data ?? [];
  return kept.some((one) => one.sessionId === sessionId && one.tab === target?.tab) ? (
    <Bookmark
      aria-label="Kept at hand"
      data-console-kept-mark
      className="aperture:size-3 aperture:shrink-0 aperture:opacity-60"
    />
  ) : null;
}

function SessionItems() {
  return <SessionActionsSubmenu actions={useContext(Actions)} />;
}

/**
 * What the console adds to the workbench. The way to the sidebar, which has no title bar
 * of the console's here: it stands before the tabs, where a narrow window and a finger
 * find it as well. And what is done with the session, in the browser's menu.
 */
const CONTRIBUTIONS: ReadonlyArray<WorkbenchContribution> = [
  {
    id: "console.sidebar",
    slot: "titlebar.start",
    component: () => (
      <SidebarTrigger
        data-console-sidebar-trigger
        className="aperture:aspect-square aperture:h-full aperture:w-auto aperture:shrink-0 aperture:rounded-none"
      />
    ),
  },
  {
    // A phone's workbench has no title bar: the way to the sidebar is in its menu.
    id: "console.sidebar.phone",
    slot: "menu.phone",
    group: "console",
    order: 1000,
    component: function SidebarItem() {
      const { toggleSidebar } = useSidebar();
      return (
        <DropdownMenuItem data-console-sidebar-trigger onClick={toggleSidebar}>
          <PanelLeft />
          Open the sidebar
        </DropdownMenuItem>
      );
    },
  },
  { id: "console.kept-mark", slot: "tab.marks", component: KeptMark },
  {
    id: "console.keep-tab",
    slot: "menu.tab",
    group: "tab",
    order: 440,
    component: KeepTabItem,
  },
  {
    id: "console.session",
    slot: "menu.browser",
    group: "console.session",
    order: 50,
    component: SessionItems,
  },
  {
    id: "console.session.phone",
    slot: "menu.phone",
    group: "session",
    order: 800,
    component: SessionItems,
  },
];

const isTheme = (theme: string | undefined): theme is ApertureTheme =>
  theme === "light" || theme === "dark" || theme === "system";

/**
 * A session that was asked for a moment ago, before it is there: it starts, and the address
 * becomes the session's own once it has one. Going back does not lead here again.
 */
export function NewSessionWorkbench({ sessionKey }: { sessionKey: string }) {
  const asked = useNewSession(sessionKey);

  if (asked?.state === "made") {
    return <Navigate to="/-/sessions/$sessionId" params={{ sessionId: asked.id }} replace />;
  }
  if (asked === undefined) {
    return <State>This session was asked for on a page that is gone.</State>;
  }
  if (asked.state === "failed") {
    return (
      <State
        note="failed"
        action={
          <Button data-console-create-again onClick={() => askAgain(sessionKey)}>
            Try again
          </Button>
        }
      >
        <span role="alert" className="aperture:text-destructive">
          The session was not created: {told(asked.error)}
        </span>
      </State>
    );
  }
  return <WorkbenchSkeleton note="asked">Starting…</WorkbenchSkeleton>;
}

const idle = () => () => undefined;

/** How long a session may take to draw itself before what stands in for it steps aside. */
const DRAWN_WITHIN_MS = 15_000;

/**
 * One session, opened: its workbench, connected at the session's path. The browser
 * carries what lets it in, and the proxy before the nodes turns that into a ticket.
 */
export function SessionWorkbench({
  sessionId,
  tab,
  opensNew = false,
}: {
  sessionId: string;
  tab?: number;
  /** Asks for one more tab, which is opened once the session can be asked. */
  opensNew?: boolean;
}) {
  const [awaitsNew, setAwaitsNew] = useState(false);
  const session = useSessionQuery(sessionId);
  // The tab asked for is the one watched first, and no more: the address says it no
  // longer, and the session's own choice is what a reload comes back to.
  const [firstTab, setFirstTab] = useState(tab);
  const navigate = useNavigate();
  const goTo = useEffectEvent((asked: number) => {
    // Gone to from the sidebar while the session is open already.
    if (client === null) {
      setFirstTab(asked);
    } else {
      client.select(asked);
    }
  });
  useEffect(() => {
    if (tab !== undefined) {
      goTo(tab);
      void navigate({ to: ".", search: {}, replace: true });
    }
  }, [tab, navigate]);
  useEffect(() => {
    if (opensNew) {
      setAwaitsNew(true);
      void navigate({ to: ".", search: {}, replace: true });
    }
  }, [opensNew, navigate]);
  const resume = useSessionActionMutation("resume");
  const account = useAccountQuery();
  const onlooks = useOnlooks()(session.data?.workspaceId ?? null);
  const mayResume = useMay("sessions:write") && !onlooks;
  // Opening a session that rests resumes it, once: one suspended while it is open stays so.
  const [resumesOnInitialOpen, setResumesOnInitialOpen] = useState<boolean>();
  if (session.data !== undefined && resumesOnInitialOpen === undefined) {
    setResumesOnInitialOpen(session.data.desiredState === "suspended");
  }
  const [client, setClient] = useState<Session | null>(null);
  const watch = useCallback((opened: Session | null) => {
    expose(opened);
    setClient(opened);
  }, []);
  // The tab is named after the page that is watched; after the session until there is one.
  const watched = useSyncExternalStore(
    client?.subscribe ?? idle,
    () =>
      client?.getSnapshot().targets.find((target) => target.tab === client.getSnapshot().selected)
        ?.title,
  );
  useDocumentTitle(watched || (session.data?.label ?? "Session"));
  // Once the session shows a tab, a connection made again shows the one watched then.
  const selected = useSyncExternalStore(
    client?.subscribe ?? idle,
    () => client?.getSnapshot().selected,
  );
  useEffect(() => {
    if (selected === undefined) {
      return undefined;
    }
    noteWatched({ sessionId, tab: selected });
    return () => noteWatched(undefined);
  }, [sessionId, selected]);
  // Where else its tabs are listed they are as its node tells: asked again as they change.
  const queries = useQueryClient();
  const order = useSyncExternalStore(client?.subscribe ?? idle, () =>
    client
      ?.getSnapshot()
      .targets.map((target) => target.tab)
      .join(),
  );
  useEffect(() => {
    if (order) {
      void queries.invalidateQueries({ queryKey: queryKeys.tabs(sessionId, "running") });
    }
  }, [queries, sessionId, order]);
  if (selected !== undefined && firstTab !== undefined) {
    setFirstTab(undefined);
  }
  // The session tells whether it is being restored and its tabs, and then who is in it: from
  // there on it takes what is asked, but for a new tab while it is being restored.
  const listens = useSyncExternalStore(client?.subscribe ?? idle, () => {
    const snapshot = client?.getSnapshot();
    return snapshot?.presence !== undefined && snapshot.restoring === undefined;
  });
  useEffect(() => {
    if (awaitsNew && listens && client !== null) {
      setAwaitsNew(false);
      client.newTab();
    }
  }, [awaitsNew, listens, client]);
  const unanswered = useUnanswered(session);

  // It runs: asking it to is done with, and a later rest is told as one.
  // One that is being restored runs for whoever looks: its workbench says what it is at.
  const runs =
    session.data?.observedState === "running" || session.data?.observedState === "restoring";
  useEffect(() => {
    if (runs) {
      resume.reset();
    }
  }, [runs, resume.reset]);

  const rests = session.data?.desiredState === "suspended";
  const resumesOnOpen = rests && resumesOnInitialOpen === true && mayResume && resume.isIdle;
  useEffect(() => {
    if (resumesOnOpen) {
      setResumesOnInitialOpen(false);
      resume.mutate(sessionId);
    }
  }, [resumesOnOpen, resume.mutate, sessionId]);

  // A node suspends a session that sat idle and keeps it to run: it wakes once it is
  // reached, and the workbench reaches it only once it runs. Opening it is reaching it.
  const asleep =
    session.data?.desiredState === "running" && session.data.observedState === "suspended";
  const wakes = asleep && mayResume && resume.isIdle;
  useEffect(() => {
    if (wakes) {
      resume.mutate(sessionId);
    }
  }, [wakes, resume.mutate, sessionId]);

  if (unanswered) {
    return (
      <State note="unanswered" action={<TryNow />}>
        <NotAnsweringNote />
      </State>
    );
  }
  // What was shown before stays while Aperture does not answer what became of it.
  if (session.isError && !notAnswering(session.error)) {
    return <State note="missing">{told(session.error, "The session was not looked up.")}</State>;
  }
  if (session.data === undefined) {
    // Its card's picture moves into this one's place while the session is asked for.
    return <WorkbenchSkeleton picture={openedPicture(sessionId)} />;
  }
  // What it was opened from, or what it showed when it last rested.
  const kept =
    openedPicture(sessionId) ??
    (session.data.path === null
      ? undefined
      : `${session.data.path}/preview.png?at=${restedAt(session.data)}`);
  const { observedState, unreachableSince, failure } = session.data;
  // Asked to run: what follows is the wait for it, whatever the record still says.
  const starting = resume.isPending || resume.isSuccess;
  const { path } = session.data;
  if (path === null || observedState === "gone") {
    return <State session={session.data}>This session is on no node any more.</State>;
  }
  if (unreachableSince !== null) {
    return (
      <State session={session.data} note="unreachable">
        The session's node is out of reach. It is shown again when the node is back.
      </State>
    );
  }
  if (observedState === "failed" && !starting) {
    return (
      <State
        session={session.data}
        note="failed"
        action={
          mayResume ? (
            <Button onClick={() => resume.mutate(sessionId)}>Start again</Button>
          ) : undefined
        }
      >
        The session failed{failure === null ? "." : `: ${failure}`}
      </State>
    );
  }
  // Whoever is signed in is not known yet, or it is about to be resumed.
  if (rests && (account.isPending || resumesOnOpen)) {
    return (
      <WorkbenchSkeleton note="starting" picture={kept}>
        Starting…
      </WorkbenchSkeleton>
    );
  }
  if (rests && !starting) {
    return (
      <State
        session={session.data}
        note="suspended"
        action={
          mayResume ? (
            <Button data-console-resume onClick={() => resume.mutate(sessionId)}>
              Resume
            </Button>
          ) : undefined
        }
      >
        Suspended
        {resume.isError ? (
          <span role="alert" className="aperture:text-destructive">
            It was not resumed: {told(resume.error)}
          </span>
        ) : mayResume ? null : onlooks ? (
          <span>Join the workspace to resume it.</span>
        ) : (
          <span>You may not resume it: that is for whoever may change the session.</span>
        )}
      </State>
    );
  }
  if (asleep && (resume.isError || !mayResume)) {
    return (
      <State
        session={session.data}
        note="asleep"
        action={
          mayResume ? (
            <Button data-console-resume onClick={() => resume.mutate(sessionId)}>
              Resume
            </Button>
          ) : undefined
        }
      >
        Asleep after sitting idle
        {resume.isError ? (
          <span role="alert" className="aperture:text-destructive">
            It was not woken: {told(resume.error)}
          </span>
        ) : onlooks ? (
          <span>Join the workspace to wake it.</span>
        ) : (
          <span>You may not wake it: that is for whoever may change the session.</span>
        )}
      </State>
    );
  }
  if (!runs) {
    return (
      <WorkbenchSkeleton note="starting" picture={kept}>
        Starting…
      </WorkbenchSkeleton>
    );
  }
  return <Running session={{ ...session.data, path }} kept={kept} watch={watch} tab={firstTab} />;
}

type RunningProps = {
  session: SessionRecord & { path: string };
  kept: string | undefined;
  /** The tab watched first; the one the session watched last without. */
  tab: number | undefined;
  watch: (opened: Session | null) => void;
};

/** The session's workbench, with what is done with the session in its menu. */
function Running({ session, kept, watch, tab }: RunningProps) {
  const [drawnPath, setDrawnPath] = useState<string>();
  const drawn = drawnPath === session.path;
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  const into = useContext(SideTabsElement);
  const onlooks = useOnlooks()(session.workspaceId);
  const keep = useKeepAtHand();
  const { actions, dialogs } = useSessionActions(
    session,
    () => void navigate({ to: "/-/sessions" }),
  );
  useOfferCommands(
    `Session · ${session.label ?? "Unnamed"}`,
    useMemo(
      () =>
        actions
          .filter((action) => action.key !== "open")
          .map((action) => ({ ...action, keywords: ["session"] })),
      [actions],
    ),
  );
  useFork(() => {
    if (drawn) {
      return undefined;
    }
    return Effect.sleep(DRAWN_WITHIN_MS).pipe(
      Effect.andThen(Effect.sync(() => setDrawnPath(session.path))),
    );
  }, [drawn, session.path]);

  // Connected anew when the session moves: its path is another then.
  return (
    <div className="aperture:relative aperture:flex aperture:min-h-0 aperture:flex-1 aperture:flex-col">
      <Actions.Provider value={actions}>
        <OpenSession.Provider value={onlooks ? undefined : session.id}>
          <ApertureSession
            rests
            sideTabs={{
              into,
              onDrag: (dragged, at, dropped) => {
                if (keep === undefined || onlooks) {
                  return false;
                }
                const one = { sessionId: session.id, tab: dragged };
                if (!dropped || at === undefined) {
                  dragAt(one, at);
                  return false;
                }
                const before = dropAt(one, at);
                if (before === undefined) {
                  return false;
                }
                keep({ one, kept: true, before });
                return true;
              },
            }}
            key={session.path}
            url={session.path}
            tab={tab}
            theme={isTheme(theme) ? theme : "system"}
            onThemeChange={setTheme}
            onSession={watch}
            onDrawn={() => setDrawnPath(session.path)}
            features={{ toaster: false }}
            contributions={CONTRIBUTIONS}
          />
        </OpenSession.Provider>
      </Actions.Provider>
      {/* Until the session draws itself: no empty picture between the two. */}
      {drawn ? null : <WorkbenchSkeleton over note="connecting" picture={kept} />}
      {dialogs}
    </div>
  );
}
