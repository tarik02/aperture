import type { Engine, ProxyConfig } from "@aperture-browser/control-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { noteAsked } from "#/features/session/new-sessions.ts";
import { call } from "#/lib/api.ts";
import { toastMutationError } from "#/lib/mutation-toast.ts";
import type { Session } from "#/features/session/session.queries.ts";
import { queryKeys } from "#/lib/query-keys.ts";
import { Sessions } from "@aperture-browser/control-api/client";

/** What is done to a session, by the name it is asked for by. */
const SESSION_ACTIONS = {
  suspend: Sessions.suspend,
  resume: Sessions.resume,
  delete: Sessions.delete,
} as const;

type NewSessionOptions = {
  engine?: Engine;
  snapshotId?: string;
  label?: string;
  workspaceId?: string;
  tags?: Record<string, string>;
  proxy?: ProxyConfig;
};

/**
 * Asks for a session and opens its workbench at once, before there is a session: the
 * workbench says it starts, and takes the session's address when there is one.
 */
export function useOpenNewSession() {
  const queries = useQueryClient();
  const navigate = useNavigate();
  return (options: NewSessionOptions = {}) => {
    // What it fails with is told in the workbench that waits for it, which asks again.
    const make = async () => {
      try {
        const session = await call(Sessions.create({ payload: options }));
        queries.setQueryData(queryKeys.session(session.id), session);
        return session;
      } finally {
        void queries.invalidateQueries({ queryKey: queryKeys.sessions });
      }
    };
    return navigate({ to: "/-/sessions/$sessionId", params: { sessionId: noteAsked(make) } });
  };
}

export function useDescribeSessionMutation() {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (said: { id: string; label: string | null; tags: Record<string, string> }) =>
      call(
        Sessions.describe({
          params: { id: said.id },
          payload: { label: said.label, tags: said.tags },
        }),
      ),
    onError: (error) => toastMutationError(error, "The session was not changed"),
    onSettled: () => queries.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

/** The same thing done to several sessions, told of once. */
export function useBulkSessionActionMutation(action: "suspend" | "resume" | "delete") {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: async (ids: ReadonlyArray<string>) => {
      const done = await Promise.allSettled(
        ids.map((id) => call(SESSION_ACTIONS[action]({ params: { id } }))),
      );
      return {
        done: done.filter((one) => one.status === "fulfilled").length,
        failed: done.filter((one) => one.status === "rejected").length,
      };
    },
    onSuccess: ({ done, failed }) => {
      const what = { suspend: "suspended", resume: "resumed", delete: "deleted" }[action];
      if (failed === 0) {
        toast.success(`${done} ${what}`);
      } else {
        toast.error(`${done} ${what}, ${failed} failed.`);
      }
    },
    onSettled: () => queries.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

export function useSessionActionMutation(
  action: "suspend" | "resume" | "delete",
  /** Hears of it before the sessions are asked for anew, which may take away whoever asked. */
  onDone?: () => void,
) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(SESSION_ACTIONS[action]({ params: { id } })),
    onSuccess: () => onDone?.(),
    onError: (error) => toastMutationError(error),
    onSettled: () => queries.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

/** Pins a session, which keeps it from being deleted by itself, or unpins it. */
export function usePinSessionMutation() {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      call(Sessions.pin({ params: { id }, payload: { pinned } })),
    onError: (error) => toastMutationError(error, "The session was not pinned"),
    onSettled: () => queries.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

interface StarAsked {
  readonly id: string;
  readonly starred: boolean;
  /** The starred session it goes before, or `null` for the end; left out, it stays where it is. */
  readonly before?: string | null | undefined;
}

/**
 * The sessions as they are once one is starred or unstarred, as the control plane makes
 * them: the starred of its workspace, or of its account's own, numbered again in order.
 */
const restarred = (sessions: ReadonlyArray<Session>, asked: StarAsked) => {
  const session = sessions.find((one) => one.id === asked.id);
  if (session === undefined) {
    return sessions;
  }
  const kin = (one: Session) =>
    one.workspaceId === session.workspaceId &&
    (session.workspaceId !== null || one.accountId === session.accountId);
  const others = sessions
    .filter((one) => kin(one) && one.starPosition !== null && one.id !== asked.id)
    .toSorted((one, other) => (one.starPosition ?? 0) - (other.starPosition ?? 0))
    .map((one) => one.id);
  if (asked.starred && asked.before === undefined && session.starPosition !== null) {
    return sessions;
  }
  const at =
    asked.before === undefined || asked.before === null ? -1 : others.indexOf(asked.before);
  const order = !asked.starred
    ? others
    : at === -1
      ? [...others, asked.id]
      : others.toSpliced(at, 0, asked.id);
  return sessions.map((one) => {
    if (!kin(one)) {
      return one;
    }
    const position = order.indexOf(one.id);
    return { ...one, starPosition: position === -1 ? null : position };
  });
};

/** What stars and unstars sessions, while any of it is under way. */
export const STARRING = ["sessions", "star"] as const;

/**
 * Stars a session, which shows it above the others of its workspace to everyone in it,
 * or unstars it. It is shown so at once, in the same turn as whatever asked for it, so
 * that a card dropped where it was shown stays there; and put back where the control
 * plane refuses.
 */
export function useStarSession() {
  const queries = useQueryClient();
  const mutation = useMutation({
    mutationKey: STARRING,
    // One after another, so that the control plane has them in the order they are shown.
    scope: { id: "sessions-star" },
    mutationFn: ({ id, starred, before }: StarAsked & { was: unknown }) =>
      call(
        Sessions.star({
          params: { id },
          payload: before === undefined ? { starred } : { starred, before },
        }),
      ),
    // An answer asked for before this is about what was before it.
    onMutate: () => queries.cancelQueries({ queryKey: queryKeys.sessions, exact: true }),
    onError: (error, asked) => {
      // With others still to come what was before this is before them too: they ask anew.
      if (asked.was !== undefined && queries.isMutating({ mutationKey: STARRING }) <= 1) {
        queries.setQueryData(queryKeys.sessions, asked.was);
      }
      toastMutationError(
        error,
        asked.starred ? "The session was not starred" : "The session was not unstarred",
      );
    },
    onSettled: () => {
      // The last of several asked at once: before it, what is told is about fewer of them.
      // Not waited for, or the sessions would be asked for again only once more is shown.
      if (queries.isMutating({ mutationKey: STARRING }) <= 1) {
        void queries.invalidateQueries({ queryKey: queryKeys.sessions });
      }
    },
  });
  return (asked: StarAsked) => {
    const was = queries.getQueryData<ReadonlyArray<Session>>(queryKeys.sessions);
    // Under way before it is shown: the sessions are not asked for again in between.
    mutation.mutate({ ...asked, was });
    if (was !== undefined) {
      queries.setQueryData(queryKeys.sessions, restarred(was, asked));
    }
  };
}
