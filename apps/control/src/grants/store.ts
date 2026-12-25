import type { Scope, TokenResources } from "@aperture-browser/control-api";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { Client, Grant } from "./schemas.ts";

export interface NewClient {
  readonly id: string;
  readonly name: string;
  readonly redirectUris: ReadonlyArray<string>;
  readonly createdAt: Date;
}

export interface NewGrant {
  readonly id: string;
  readonly accountId: string;
  readonly clientId: string;
  readonly scopes: ReadonlyArray<Scope>;
  readonly resources: TokenResources | null;
  readonly createdAt: Date;
}

export interface NewCode {
  readonly codeHash: string;
  readonly grantId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly expiresAt: Date;
}

/** What a code was made with, which whoever exchanges it has to match. */
export interface Code {
  readonly grantId: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
}

export interface NewToken {
  readonly tokenHash: string;
  readonly grantId: string;
  readonly kind: "access" | "refresh";
  readonly expiresAt: Date;
}

/** A reused refresh token is distinct from one the client never held. */
export type Rotation<A> =
  | { readonly _tag: "Invalid" }
  | { readonly _tag: "Reused"; readonly grant: Grant; readonly spentAt: Date }
  | { readonly _tag: "Issued"; readonly tokens: A };

/** A grant and the expiry of the token by which it is still active. */
export interface ActiveGrant extends Grant {
  readonly expiresAt: DateTime.Utc;
}

/** Where the apps that registered, people's grants to them and the grants' tokens are kept. */
export interface GrantsStoreShape {
  readonly insertClient: (client: NewClient) => Effect.Effect<Client>;
  readonly findClient: (id: string) => Effect.Effect<Option.Option<Client>>;
  /** Removes the apps that registered before then and were given no grant since, by anyone. */
  readonly deleteClientsNeverGranted: (before: Date) => Effect.Effect<void>;
  /**
   * Keeps a grant, and the code it is first exchanged by, in place of any the account gave
   * the same app before: of two given at once, the later is the one that is left.
   */
  readonly insertGrant: (grant: NewGrant, code: NewCode) => Effect.Effect<void>;
  readonly listGrants: (accountId: string) => Effect.Effect<ReadonlyArray<Grant>>;
  readonly findGrant: (id: string) => Effect.Effect<Option.Option<Grant>>;
  /**
   * Deletes a grant: it is kept, and found by nothing again. Every code and token of it
   * is removed for good.
   */
  readonly deleteGrant: (id: string, at: Date) => Effect.Effect<void>;
  /** A code that is still good, by its digest. It is gone from then on: a code is used once. */
  readonly takeCode: (codeHash: string, now: Date) => Effect.Effect<Option.Option<Code>>;
  readonly insertToken: (token: NewToken) => Effect.Effect<void>;
  /** Spend a refresh token and issue its successors in one transaction. A reader
   * of activeGrant must see either the old token or its replacements. */
  readonly rotate: <A, R>(
    tokenHash: string,
    clientId: string,
    now: Date,
    issue: (grant: Grant) => Effect.Effect<A, never, R>,
  ) => Effect.Effect<Rotation<A>, never, R>;
  /** A known grant until the last live token (including a refresh token) expires. */
  readonly activeGrant: (id: string, now: Date) => Effect.Effect<Option.Option<ActiveGrant>>;
  /** The grant of an access token that is still good. */
  readonly findByAccessToken: (
    tokenHash: string,
    now: Date,
  ) => Effect.Effect<Option.Option<ActiveGrant>>;
  /** The grant of a token of either kind that is still good: not run out, and not spent. */
  readonly findByToken: (tokenHash: string, now: Date) => Effect.Effect<Option.Option<Grant>>;
  /** Removes the codes and tokens that ran out: they are good for nothing. */
  readonly deleteExpired: (now: Date) => Effect.Effect<void>;
}

export class GrantsStore extends Context.Service<GrantsStore, GrantsStoreShape>()(
  "@aperture-browser/control/GrantsStore",
) {}
