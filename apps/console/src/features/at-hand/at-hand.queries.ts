import type { AtHand } from "@aperture-browser/control-api";
import { AtHands } from "@aperture-browser/control-api/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { useMay } from "#/features/auth/access.ts";
import type { Session } from "#/features/session/session.queries.ts";
import { call, consoleRuntime } from "#/lib/api.ts";
import { toastMutationError } from "#/lib/mutation-toast.ts";
import { queryKeys } from "#/lib/query-keys.ts";

export type { AtHand };

/** Names one thing kept at hand among the others. */
export const atHandKey = ({ sessionId, tab }: AtHand) => `${sessionId}/${tab ?? ""}`;

export function useAtHandQuery() {
  return useQuery({
    queryKey: queryKeys.atHand,
    queryFn: () => call(AtHands.list),
    enabled: useMay("sessions:read"),
    staleTime: 10_000,
  });
}

export function useIsKept(one: AtHand) {
  const kept = useAtHandQuery().data ?? [];
  return kept.some((other) => atHandKey(other) === atHandKey(one));
}

export interface KeepAsked {
  readonly one: AtHand;
  readonly kept: boolean;
  /** What it goes before, or `null` for the end; left out, it stays where it is. */
  readonly before?: AtHand | null | undefined;
}

/** What is kept once one is kept or let go, as the control plane has it. */
export const keptAfter = (all: ReadonlyArray<AtHand>, { one, kept, before }: KeepAsked) => {
  const key = atHandKey(one);
  if (kept && before === undefined && all.some((other) => atHandKey(other) === key)) {
    return all;
  }
  const others = all.filter((other) => atHandKey(other) !== key);
  if (!kept) {
    return others;
  }
  const at = before ? others.findIndex((other) => atHandKey(other) === atHandKey(before)) : -1;
  return others.toSpliced(at === -1 ? others.length : at, 0, one);
};

const KEEPING = ["at-hand", "keep"] as const;

/**
 * Keeps something at hand or lets go of it, shown at once and put back where it is refused.
 * None for who only reads sessions, and has nothing to change here.
 */
export function useKeepAtHand() {
  const may = useMay("sessions:write");
  const queries = useQueryClient();
  const { mutate } = useMutation({
    mutationKey: KEEPING,
    scope: { id: "at-hand" },
    mutationFn: ({ one, kept, before }: KeepAsked) =>
      call(AtHands.keep({ payload: { ...one, kept, before } })),
    onMutate: async (asked) => {
      await queries.cancelQueries({ queryKey: queryKeys.atHand });
      queries.setQueryData<ReadonlyArray<AtHand>>(queryKeys.atHand, (all) =>
        keptAfter(all ?? [], asked),
      );
    },
    onError: (error) => toastMutationError(error, "What is kept at hand was not changed"),
    onSettled: () => {
      if (queries.isMutating({ mutationKey: KEEPING }) <= 1) {
        void queries.invalidateQueries({ queryKey: queryKeys.atHand });
      }
    },
  });
  if (!may) {
    return undefined;
  }
  return (asked: KeepAsked) => {
    mutate(asked);
    if (asked.kept && asked.one.tab !== null) {
      const { sessionId } = asked.one;
      // The list is not asked for while the sidebar is closed: the open session is known by itself.
      const session = [
        queries.getQueryData<Session>(queryKeys.session(sessionId)),
        queries
          .getQueryData<ReadonlyArray<Session>>(queryKeys.sessions)
          ?.find((one) => one.id === sessionId),
      ].find((one) => one?.observedState === "running" && one.path !== null);
      if (session !== undefined) {
        // One that is kept is not to close by itself. A tab that is gone meanwhile has
        // nothing to be told.
        void consoleRuntime.runPromise(
          HttpClientRequest.put(`${session.path}/targets/${asked.one.tab}/auto-close`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ after_seconds: null }),
            HttpClient.execute,
            Effect.ignore,
          ),
        );
      }
    }
  };
}
