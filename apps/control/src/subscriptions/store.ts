import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { Credential } from "../accounts/service.ts";
import type { EndpointProblem, Subscription } from "./schemas.ts";

export type NewSubscription = Pick<
  Subscription,
  | "id"
  | "credentialKind"
  | "credentialId"
  | "sessionId"
  | "filter"
  | "url"
  | "secret"
  | "since"
  | "cursor"
  | "expiresAt"
>;

export interface Renewal {
  readonly expiresAt: Date;
  /** Null, where it keeps the one it has. */
  readonly secret: { readonly sealed: string; readonly previousUntil: Date } | null;
}

export interface Taking {
  readonly urls: ReadonlySet<string>;
  readonly lease: string;
  readonly now: Date;
  readonly until: Date;
  readonly most: number;
}

export interface BegunMessage {
  readonly about: string;
  readonly id: string;
}

export interface Progress {
  readonly cursor: string | null;
  readonly deliveredAt: Date | null;
  readonly problem: EndpointProblem | null;
  /** When the lease runs out now. */
  readonly until: Date;
}

/**
 * Where webhook subscriptions are kept. One is worked on by whoever took it, under a lease:
 * a program that ends without giving it back loses it when the lease does. What is written
 * under a lease that was lost changes nothing.
 */
export interface SubscriptionsStoreShape {
  /** One that has not run out or ended. */
  readonly find: (id: string, now: Date) => Effect.Effect<Option.Option<Subscription>>;
  readonly count: (credential: Credential, now: Date) => Effect.Effect<number>;
  /** Adds it, due at once. False, where a live one has its id. */
  readonly insert: (subscription: NewSubscription, now: Date) => Effect.Effect<boolean>;
  /** Keeps it for longer and tries it again at once, suspended or not. A new secret goes before the one it had. */
  readonly renew: (
    id: string,
    renewal: Renewal,
    now: Date,
  ) => Effect.Effect<Option.Option<Subscription>>;
  /** Whether there was one. */
  readonly remove: (id: string) => Effect.Effect<boolean>;
  readonly removeExpired: (now: Date) => Effect.Effect<void>;
  /**
   * A session's events stand at the cursor: whatever stands elsewhere is due, unless it is
   * suspended or waits to be tried again. Whether any is.
   */
  readonly heard: (sessionId: string, cursor: string, now: Date) => Effect.Effect<boolean>;
  /**
   * Takes what is due and nobody works on, the longest due first: of the addresses this
   * program sends to, as another one may be told of more.
   */
  readonly take: (taking: Taking) => Effect.Effect<ReadonlyArray<Subscription>>;
  /** Keeps the id of a message before it is first sent. False, if the lease was lost. */
  readonly begin: (id: string, lease: string, message: BegunMessage) => Effect.Effect<boolean>;
  /**
   * Moves it past what the endpoint took or does not want, or what was not for it. False,
   * if the lease was lost.
   */
  readonly advance: (id: string, lease: string, to: Progress) => Effect.Effect<boolean>;
  /** Gives it back until something is heard of its session. */
  readonly release: (id: string, lease: string) => Effect.Effect<void>;
  /** Gives it back for whoever comes next, from that moment on. */
  readonly handOver: (id: string, lease: string, dueAt: Date) => Effect.Effect<void>;
  /** The endpoint failed: it is tried again, later each time, and suspended in the end. */
  readonly retry: (
    id: string,
    lease: string,
    problem: EndpointProblem,
    now: Date,
  ) => Effect.Effect<void>;
  /** Removes it, unless it was lost: another may have come in its place. */
  readonly drop: (id: string, lease: string) => Effect.Effect<void>;
  /** Gives it back with nothing left to send but that it ended. */
  readonly end: (id: string, lease: string, code: number, now: Date) => Effect.Effect<void>;
}

export class SubscriptionsStore extends Context.Service<
  SubscriptionsStore,
  SubscriptionsStoreShape
>()("@aperture-browser/control/SubscriptionsStore") {}
