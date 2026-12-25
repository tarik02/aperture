import type * as DateTime from "effect/DateTime";
import type * as Option from "effect/Option";
import type { Scope, TokenResources } from "./schemas.ts";
/** Stable, server-side identity of an authenticated bearer. Not proof of access. */
export interface Credential {
  readonly kind: "token" | "grant";
  readonly id: string;
}

/**
 * Who a request to the control plane comes from: an account, or the holder of the
 * bootstrap token, who is an admin and no account.
 */
export interface Caller {
  /** Absent for cookie sessions and the bootstrap administrator. */
  readonly credential?: Credential;
  readonly account: Option.Option<{
    readonly id: string;
    readonly name: string;
    readonly admin: boolean;
    readonly kind: "person" | "service";
    readonly email: string | null;
    readonly createdAt: DateTime.Utc;
    readonly disabledAt: DateTime.Utc | null;
  }>;
  readonly admin: boolean;
  /** What the token it came with is held to; nothing, for one that is held to nothing. */
  readonly scopes: ReadonlyArray<Scope> | null;
  /** The resources the token it came with is held to; nothing, for one held to none. */
  readonly resources: TokenResources | null;
  /**
   * Until when the token it came with is good; never, for one that does not run out and
   * for whoever came without a token. What a caller makes outlasts it no further.
   */
  readonly expiresAt: DateTime.Utc | null;
  /** The workspaces the account is in, and what it does in each. */
  readonly workspaces: ReadonlyArray<{ readonly id: string; readonly role: "member" | "admin" }>;
}
