import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { useMay } from "#/features/auth/access.ts";
import { every } from "#/lib/answering.ts";
import { call, consoleRuntime } from "#/lib/api.ts";
import { STARRING } from "#/features/session/session.mutations.ts";
import { queryKeys } from "#/lib/query-keys.ts";
import { Sessions } from "@aperture-browser/control-api/client";

export type Session = Awaited<ReturnType<typeof listSessions>>[number];

const listSessions = () => call(Sessions.list.all({ query: {} }));

// Node state is not pushed here yet; transitions need a quicker answer than settled records.
const ASKED_EVERY = 2000;
const SETTLED_EVERY = 10_000;
/** How often a card asks what its session shows. */
const SHOWN_EVERY = 5000;

const changing = (session: Session) =>
  session.unreachableSince === null &&
  session.observedState !== "failed" &&
  session.observedState !== "gone" &&
  session.desiredState !== session.observedState;

export function useSessionsQuery(enabled = true) {
  const queries = useQueryClient();
  return useQuery({
    queryKey: queryKeys.sessions,
    queryFn: listSessions,
    // Not asked for by a token that is refused them: the answer would be the same each time.
    enabled: useMay("sessions:read") && enabled,
    staleTime: ASKED_EVERY,
    // Not while sessions are starred: what is told would be from before, and shown in
    // place of what was asked. Starring asks again once it is done.
    refetchInterval: (query) =>
      queries.isMutating({ mutationKey: STARRING }) > 0
        ? false
        : every(query.state.data?.some(changing) ? ASKED_EVERY : SETTLED_EVERY)(query),
  });
}

export function useSessionQuery(id: string) {
  return useQuery({
    queryKey: queryKeys.session(id),
    queryFn: () => call(Sessions.get({ params: { id } })),
    staleTime: ASKED_EVERY,
    refetchInterval: (query) =>
      every(
        query.state.data === undefined || changing(query.state.data) ? ASKED_EVERY : SETTLED_EVERY,
      )(query),
  });
}

/**
 * When what a session keeps of itself was last made: as it was suspended last. Its node
 * tells of it every few seconds while it rests, which is no new rest: what is kept is asked
 * for again only when this changes.
 */
export const restedAt = (session: Session) =>
  (session.suspendedSince ?? session.observedAt).epochMilliseconds;

/** A session's tabs, as its node tells of them beside their pictures. */
const ShownTabs = Schema.Struct({
  /** The tab watched last, or the newest where none was: its picture is the session's own. */
  watched: Schema.NullOr(Schema.Number),
  tabs: Schema.Array(
    Schema.Struct({
      tab: Schema.Number,
      title: Schema.String,
      url: Schema.String,
      /** What kind of picture the tab's icon is; none where its page has none. */
      icon: Schema.NullOr(Schema.String),
      /** There is a picture of it. */
      picture: Schema.Boolean,
    }),
  ),
});
export type ShownTabs = typeof ShownTabs.Type;

/** What a session's node told of its tabs, and when; nothing where it has nothing to tell. */
export interface ToldTabs {
  readonly shown: ShownTabs | null;
  readonly at: number;
}

type InStrip = Pick<ShownTabs["tabs"][number], "tab">;

/** The same with a tab moved before another, or to the end. */
export const tabMoved = (
  { shown, at }: ToldTabs,
  { tab }: InStrip,
  before: InStrip | undefined,
): ToldTabs => {
  if (shown === null) {
    return { shown, at };
  }
  const moved = shown.tabs.filter((one) => one.tab === tab);
  const others = shown.tabs.filter((one) => one.tab !== tab);
  const place = others.findIndex((one) => one.tab === before?.tab);
  return {
    shown: { ...shown, tabs: others.toSpliced(place === -1 ? others.length : place, 0, ...moved) },
    at,
  };
};

/**
 * A session's tabs: as they are while it runs, and as it kept them as it was last suspended
 * while it rests. Its node tells which, and looking wakes no session nor keeps one awake.
 * None where there is nothing to tell, as of one suspended before nodes kept its tabs.
 *
 * Asked again every few seconds while it runs, and as it rests anew. `at` is when it was
 * told, which tells a picture of a tab from the one before.
 */
export function useSessionTabsQuery(session: Session, enabled = true) {
  const path = session.path;
  const runs = session.observedState === "running" || session.observedState === "restoring";
  return useQuery({
    queryKey: queryKeys.tabs(session.id, runs ? "running" : restedAt(session)),
    queryFn: ({ signal }) =>
      consoleRuntime.runPromise(
        HttpClient.get(`${path}/previews`).pipe(
          Effect.flatMap((answer) =>
            answer.status === 404
              ? Effect.succeed(null)
              : HttpClientResponse.filterStatusOk(answer).pipe(
                  Effect.flatMap(HttpClientResponse.schemaBodyJson(ShownTabs)),
                ),
          ),
          Effect.map((shown) => ({ shown, at: Date.now() })),
        ),
        { signal },
      ),
    enabled: enabled && path !== null,
    staleTime: runs ? SHOWN_EVERY : Number.POSITIVE_INFINITY,
    refetchInterval: runs ? every(SHOWN_EVERY) : false,
    // What it showed before stays while what it shows now is asked for.
    placeholderData: keepPreviousData,
  });
}
