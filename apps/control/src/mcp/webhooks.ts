import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

/**
 * Has `events/list` say that events are delivered to webhooks. The server admits no
 * subscription by itself: `http/subscriptions.ts` answers for them before it.
 */
export const advertised = McpServer.layerEventWebhooks({
  principal: Effect.fail(new McpSchema.Forbidden({ message: "Webhooks are not kept here" })),
}).pipe(Layer.provide(FetchHttpClient.layer));
