import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import type { WebhookDestinations } from "../settings/service.ts";

/** Only the webhook client gets this lookup. It connects to the configured IP,
 * keeps the original host for TLS verification and never follows redirects. */
export const webhooks = (
  { urls, pins }: WebhookDestinations,
  options: McpServer.EventWebhooksOptions,
) => {
  if (urls.size === 0) {
    return Layer.empty;
  }
  const guard = Layer.succeed(McpServer.CallbackGuard, {
    check: (url) =>
      urls.has(url.href)
        ? Effect.void
        : Effect.fail(new McpServer.CallbackRejected({ message: "Callback not allowed" })),
  });
  const client = NodeHttpClient.layerNodeHttpOptions({
    rejectUnauthorized: true,
    lookup(host, options, done) {
      const pin = pins.get(host);
      if (!pin) {
        return done(new Error("No webhook address"), []);
      }
      const address = NetAddress.formatIp(pin);
      if (options.all) {
        return done(null, [{ address, family: 4 }]);
      }
      done(null, address, 4);
    },
  });
  return McpServer.layerEventWebhooks(options).pipe(Layer.provide([guard, client]));
};
