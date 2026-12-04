import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { useMay } from "#/features/auth/access.ts";
import { every } from "#/lib/answering.ts";
import { call, consoleRuntime } from "#/lib/api.ts";
import { STARRING } from "#/features/session/session.mutations.ts";
import { queryKeys } from "#/lib/query-keys.ts";

export type Session = Awaited<ReturnType<typeof listSessions>>[number];

const listSessions = () => call((api) => api.sessions.list({ query: {} }));

/** How often sessions are asked for again: what their nodes say of them is not pushed here yet. */
const ASKED_EVERY = 2000;
/** How often a card asks what its session shows. */
const SHOWN_EVERY = 5000;

export function useSessionsQuery() {
  const queries = useQueryClient();
  const asked = every(ASKED_EVERY);
  return useQuery({
    queryKey: queryKeys.sessions,
    queryFn: listSessions,
    // Not asked for by a token that is refused them: the answer would be the same each time.
    enabled: useMay("sessions:read"),
    // Not while sessions are starred: what is told would be from before, and shown in
    // place of what was asked. Starring asks again once it is done.
    refetchInterval: (query) =>
      queries.isMutating({ mutationKey: STARRING }) > 0 ? false : asked(query),
  });
}

export function useSessionQuery(id: string) {
  return useQuery({
    queryKey: queryKeys.session(id),
    queryFn: () => call((api) => api.sessions.get({ params: { id } })),
    refetchInterval: every(ASKED_EVERY),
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

class NodeRequestFailed extends Data.TaggedError("NodeRequestFailed")<{
  readonly message: string;
}> {}

const nodeRequestFailed = (error: unknown) =>
  new NodeRequestFailed({ message: error instanceof Error ? error.message : String(error) });

/**
 * The pages a running session has open, asked of the session itself at its path: the
 * browser carries what lets it in.
 */
export function useSessionTargetsQuery(session: Session) {
  const path = session.path;
  return useQuery({
    queryKey: queryKeys.targets(session.id),
    queryFn: ({ signal }) =>
      consoleRuntime.runPromise(
        HttpClient.get(`${path}/targets`).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Target))),
          Effect.map((targets) => ({ targets, at: Date.now() })),
          Effect.mapError(nodeRequestFailed),
        ),
        { signal },
      ),
    enabled:
      path !== null &&
      (session.observedState === "running" || session.observedState === "restoring"),
    refetchInterval: SHOWN_EVERY,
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
export function useSessionKeptTabsQuery(session: Session) {
  const path = session.path;
  const at = restedAt(session);
  return useQuery({
    queryKey: queryKeys.keptTabs(session.id, at),
    queryFn: ({ signal }) =>
      consoleRuntime.runPromise(
        HttpClient.get(`${path}/previews`).pipe(
          Effect.flatMap(
            HttpClientResponse.matchStatus({
              404: () => Effect.succeed(null),
              "2xx": HttpClientResponse.schemaBodyJson(KeptTabs),
              orElse: (answer) =>
                Effect.fail(
                  new NodeRequestFailed({ message: `the node answered ${answer.status}` }),
                ),
            }),
          ),
          Effect.mapError(nodeRequestFailed),
        ),
        { signal },
      ),
    enabled: path !== null && session.observedState === "suspended",
    staleTime: Number.POSITIVE_INFINITY,
    // What it kept as it rested before stays while what it kept now is asked for.
    placeholderData: keepPreviousData,
  });
}
