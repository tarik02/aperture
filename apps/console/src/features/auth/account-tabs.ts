import { useAccess } from "#/features/auth/access.ts";
import { useAccountQuery, usePersonQuery } from "#/features/auth/auth.queries.ts";
import { useToken } from "#/lib/token.ts";

/** What is the account's own, each kind of it a tab of the account's page with its address. */
export const ACCOUNT_TABS = [
  { id: "security", title: "Security", to: "/-/account/security" },
  { id: "tokens", title: "API tokens", to: "/-/account/tokens" },
  { id: "connections", title: "Connections", to: "/-/account/connections" },
] as const;

export type AccountTab = (typeof ACCOUNT_TABS)[number];

/**
 * The tabs whoever is signed in is offered. How one signs in is a person's: a token signs
 * in with nothing else. What acts for the account is for whoever may make tokens.
 */
export function useAccountTabs(): ReadonlyArray<AccountTab> {
  const person = usePersonQuery();
  // Whoever signed in with no token is a person: known before they are asked for, so that
  // nothing moves when the answer comes.
  const signsIn = useToken() === undefined && person.data !== null;
  const acts = useAccess().may("tokens:write");
  return ACCOUNT_TABS.filter((tab) => (tab.id === "security" ? signsIn : acts));
}

/**
 * Whether the account's own settings are offered: what a user says of their own sessions is
 * for whoever changes them all, and a token held to resources changes what it reaches alone.
 */
export function useOwnSettingsOffered() {
  const unheld = useAccountQuery().data?.resources === null;
  return useAccess().may("sessions:write") && unheld;
}
