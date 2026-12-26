import type * as McpSchema from "effect/ai/McpSchema";
import type * as McpServer from "effect/ai/McpServer";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { Credential } from "../accounts/service.ts";
import type { BrowserFilter } from "../mcp/schemas.ts";
import type { EndpointProblem } from "./schemas.ts";

export interface Subscribing {
  readonly filter: BrowserFilter;
  readonly url: string;
  readonly secret: string;
  /** Where to start; from now on without. */
  readonly cursor: string | null;
  readonly maxAgeMs: number | undefined;
  /** How long to keep it unless it is renewed: as long as can be for `null`. */
  readonly ttlMs: number | null | undefined;
}

export interface Subscribed {
  readonly id: string;
  readonly refreshBefore: string;
  readonly cursor: string | null;
  readonly truncated: boolean;
  /** How it went so far, for one that was there already. */
  readonly deliveryStatus?: {
    /** Not, where it was suspended until this renewed it. */
    readonly active: boolean;
    readonly lastDeliveryAt: string | null;
    readonly lastError: EndpointProblem | null;
  };
}

/** Webhook subscriptions to the browser events of sessions. */
export interface SubscriptionsShape {
  /**
   * Has a session's events sent to an address of the settings, or renews that. Whose it is,
   * the address and the filter make a subscription what it is: asked for again, it is the
   * same one, and goes on from where it was.
   */
  readonly subscribe: (
    credential: Credential,
    asked: Subscribing,
  ) => Effect.Effect<Subscribed, McpServer.EventError | McpSchema.CallbackEndpointError>;
  readonly unsubscribe: (
    credential: Credential,
    asked: Pick<Subscribing, "filter" | "url">,
  ) => Effect.Effect<void, McpSchema.NotFound>;
  /** A node told where the events of its session stand. */
  readonly heard: (sessionId: string, cursor: string) => Effect.Effect<void>;
}

export class Subscriptions extends Context.Service<Subscriptions, SubscriptionsShape>()(
  "@aperture-browser/control/Subscriptions",
) {}
