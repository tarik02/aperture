import { useQuery } from "@tanstack/react-query";
import { every } from "#/lib/answering.ts";
import { call } from "#/lib/api.ts";
import { queryKeys } from "#/lib/query-keys.ts";
import { Nodes } from "@aperture-browser/control-api/client";

/** How often the nodes are asked for again: one that falls silent is told so soon. */
const ASKED_EVERY = 5000;

export function useNodesQuery() {
  return useQuery({
    queryKey: queryKeys.nodes,
    queryFn: () => call(Nodes.list.all()),
    refetchInterval: every(ASKED_EVERY),
  });
}

const listRegistrationTokens = () => call(Nodes.registrationTokens.all());

export type RegistrationToken = Awaited<ReturnType<typeof listRegistrationTokens>>[number];

export function useRegistrationTokensQuery() {
  return useQuery({
    queryKey: queryKeys.registrationTokens,
    queryFn: listRegistrationTokens,
  });
}
