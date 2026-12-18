import type { Caller, TokenResources } from "@aperture-browser/control-api";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

/**
 * What a caller reaches of what is an account's own or a workspace's, as the database is
 * asked for it: the account's own, what is of the workspaces it is in, and of that only what
 * a token held to resources names. Being an admin makes nobody else's the caller's.
 */
export interface Reach {
  readonly accountId: string | null;
  readonly workspaceIds: ReadonlyArray<string>;
  readonly resources: TokenResources | null;
}

export const reachOf = (caller: Caller): Reach => ({
  accountId: Option.match(caller.account, { onNone: () => null, onSome: (account) => account.id }),
  workspaceIds: caller.workspaces.map((workspace) => workspace.id),
  resources: caller.resources,
});

/** `IN ()` is no SQL: what is in none of nothing is false. */
const within = (sql: SqlClient.SqlClient, column: string, ids: ReadonlyArray<string>) =>
  ids.length === 0 ? sql.literal("FALSE") : sql`${sql(column)} IN ${sql.in(ids)}`;

const anyOf = (sql: SqlClient.SqlClient, clauses: ReadonlyArray<Fragment>) =>
  clauses.length === 0 ? sql.literal("FALSE") : sql.or(clauses);

/**
 * Whether a row of sessions or of snapshots is reached, as `accounts/caller.ts`'s `reaches`
 * tells of one already read: by its `id`, `account_id` and `workspace_id`.
 */
export const reached = (
  sql: SqlClient.SqlClient,
  reach: Reach,
  kind: keyof Pick<TokenResources, "sessions" | "snapshots">,
): Fragment => {
  const held = anyOf(sql, [
    ...(reach.accountId === null
      ? []
      : [sql`(account_id = ${reach.accountId} AND workspace_id IS NULL)`]),
    within(sql, "workspace_id", reach.workspaceIds),
  ]);
  const { resources } = reach;
  if (resources === null) {
    return held;
  }
  return sql.and([
    held,
    anyOf(sql, [
      within(sql, "id", resources[kind]),
      within(sql, "workspace_id", resources.workspaces),
    ]),
  ]);
};

/**
 * Whether a row of workspaces is reached by its `id`: one the caller is in, and named by a
 * token held to resources. An admin reaches no more of them than anyone else.
 */
export const reachedWorkspace = (sql: SqlClient.SqlClient, reach: Reach): Fragment =>
  reach.resources === null
    ? within(sql, "id", reach.workspaceIds)
    : sql.and([
        within(sql, "id", reach.workspaceIds),
        within(sql, "id", reach.resources.workspaces),
      ]);

/** What is an account's own, and of no workspace. */
export const ownOf = (accountId: string): Reach => ({
  accountId,
  workspaceIds: [],
  resources: null,
});
