import type { Scope, TokenResources } from "@aperture-browser/control-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { call } from "#/lib/api.ts";
import { toastMutationError } from "#/lib/mutation-toast.ts";
import { queryKeys } from "#/lib/query-keys.ts";
import { Grants } from "@aperture-browser/control-api/client";

type Approval = {
  clientId: string;
  redirectUri: string;
  state: string | undefined;
  codeChallenge: string;
  /** What the app does: at least one thing. */
  scopes: readonly [Scope, ...Scope[]];
  /** What it reaches; all that the account does, without. */
  resources: TokenResources | undefined;
};

/** Gives an app a grant, and tells where the browser goes back to it. */
export function useApproveMutation() {
  return useMutation({
    mutationFn: (approval: Approval) => call(Grants.approve({ payload: approval })),
    onError: (error) => toastMutationError(error, "The app was not connected"),
  });
}

export function useRevokeGrantMutation() {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(Grants.revoke({ params: { id } })),
    onError: (error) => toastMutationError(error, "The app was not disconnected"),
    onSettled: () => queries.invalidateQueries({ queryKey: queryKeys.grants }),
  });
}
