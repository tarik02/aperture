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

/** A page a session has open, as the session's own `targets` route tells it. */
const Target = Schema.Struct({
  id: Schema.String,
  tab: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  /** It is the tab watched last, which whoever opens the session watches. */
  watched: Schema.optional(Schema.Boolean),
});
export type Target = typeof Target.Type;

/**
 * The pages a running session has open, asked of the session itself at its path: the
 * browser carries what lets it in.
 */
export function useSessionTargetsQuery(session: Session, enabled = true) {
  const path = session.path;
  return useQuery({
    queryKey: queryKeys.targets(session.id),
    queryFn: ({ signal }) =>
      consoleRuntime.runPromise(
        HttpClient.get(`${path}/targets?glance`).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Target))),
          Effect.map((targets) => ({ targets, at: Date.now() })),
        ),
        { signal },
      ),
    enabled:
      enabled &&
      path !== null &&
      (session.observedState === "running" || session.observedState === "restoring"),
    staleTime: SHOWN_EVERY,
    refetchInterval: every(SHOWN_EVERY),
  });
}

/** The tabs of a session as it was last suspended, as its node keeps them beside their pictures. */
const KeptTabs = Schema.Struct({
  /** The tab watched last, whose picture is the session's own. */
  watched: Schema.NullOr(Schema.Number),
  tabs: Schema.Array(
    Schema.Struct({
      tab: Schema.Number,
      title: Schema.String,
      url: Schema.String,
      /** What kind of picture the tab's icon is; none where its page had none. */
      icon: Schema.NullOr(Schema.String),
      /** Its picture was kept. */
      picture: Schema.Boolean,
    }),
  ),
});
export type KeptTabs = typeof KeptTabs.Type;

/**
 * The tabs a session that rests had as it was last suspended; none where its node kept
 * none of them, as for one suspended before nodes did. Asked again as it rests anew.
 */
export function useSessionKeptTabsQuery(session: Session, enabled = true) {
  const path = session.path;
  const at = restedAt(session);
  return useQuery({
    queryKey: queryKeys.keptTabs(session.id, at),
    queryFn: ({ signal }) =>
      consoleRuntime.runPromise(
        HttpClient.get(`${path}/previews`).pipe(
          Effect.flatMap((answer) =>
            answer.status === 404
              ? Effect.succeed(null)
              : HttpClientResponse.filterStatusOk(answer).pipe(
                  Effect.flatMap(HttpClientResponse.schemaBodyJson(KeptTabs)),
                ),
          ),
        ),
        { signal },
      ),
    enabled: enabled && path !== null && session.observedState === "suspended",
    staleTime: Number.POSITIVE_INFINITY,
    // What it kept as it rested before stays while what it kept now is asked for.
    placeholderData: keepPreviousData,
  });
}
