import { useQuery } from "@tanstack/react-query";
import { call } from "#/lib/api.ts";
import { Providers } from "@aperture-browser/control-api/client";

/** The providers are this feature's alone: nothing else's answers go stale with them. */
export const PROVIDERS_KEY = ["sign-in-providers"] as const;

const listProviders = () => call(Providers.list());

export type Provider = Awaited<ReturnType<typeof listProviders>>["providers"][number];

export function useProvidersQuery() {
  return useQuery({ queryKey: PROVIDERS_KEY, queryFn: listProviders });
}
