import { type Caller, covers, type Scope } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Forbidden } from "../errors.ts";
import type { Account } from "./schemas.ts";

/** Scope is independent of ownership: a token needs both. */
export const withScope = (scope: Scope) => (caller: Caller) =>
  covers(caller.scopes, scope)
    ? Effect.succeed(caller)
    : Effect.fail(new Forbidden({ message: `this token is not for ${scope}` }));

/** The caller's account, for what is an account's alone to do: make sessions, take snapshots. */
export const accountOf = (caller: Caller): Effect.Effect<Account, Forbidden> =>
  Option.match(caller.account, {
    onNone: () =>
      Effect.fail(
        new Forbidden({ message: "this is an account's to do, and this token is of none" }),
      ),
    onSome: Effect.succeed,
  });

/**
 * Whose something is: a workspace's where it names one, whoever made it, and otherwise the
 * own of the account that did.
 */
export interface Owned {
  readonly accountId: string | null;
  readonly workspaceId: string | null;
}

/** A session or a snapshot, as a token's resources name one. */
export interface Resource {
  readonly kind: "sessions" | "snapshots";
  readonly id: string;
}

/** Whether something is the caller's as an account: its own, or of a workspace it is in. */
const held = (caller: Caller, owned: Owned) =>
  owned.workspaceId === null
    ? Option.exists(caller.account, (account) => account.id === owned.accountId)
    : caller.workspaces.some((workspace) => workspace.id === owned.workspaceId);

/** Whether a token held to resources names the thing, or the workspace it is of. */
const named = (caller: Caller, owned: Owned, resource?: Resource) =>
  caller.resources === null ||
  resource === undefined ||
  caller.resources[resource.kind].includes(resource.id) ||
  (owned.workspaceId !== null && caller.resources.workspaces.includes(owned.workspaceId));

/**
 * Whether a session or a snapshot is the caller's: their own account's, or of a workspace
 * they are in. Being an admin makes nobody else's theirs. A token held to resources
 * reaches of that only what it names: the thing itself, or the workspace it is of.
 */
export const reaches = (caller: Caller, owned: Owned, resource?: Resource) =>
  held(caller, owned) && named(caller, owned, resource);

/** Whether the caller administers what an account has, such as its tokens: its own or, as an admin, anyone's. */
export const administers = (caller: Caller, accountId: string) =>
  caller.admin || Option.exists(caller.account, (account) => account.id === accountId);
