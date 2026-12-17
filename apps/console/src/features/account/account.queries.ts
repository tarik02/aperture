import { useQuery } from "@tanstack/react-query";
import { call } from "#/lib/api.ts";
import { queryKeys } from "#/lib/query-keys.ts";
import { Accounts } from "@aperture-browser/control-api/client";

const listAccounts = () => call(Accounts.list.all());

export type Account = Awaited<ReturnType<typeof listAccounts>>[number];

export function useAccountsQuery(enabled = true) {
  return useQuery({ queryKey: queryKeys.accounts, queryFn: listAccounts, enabled });
}
