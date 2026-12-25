// The callback client uses Node network address rules and pinned lookups.
// oxlint-disable-next-line import/no-nodejs-modules
import { BlockList, isIPv4 } from "node:net";
import { CurrentCaller, covers } from "@aperture-browser/control-api";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { bearerOf } from "../http/caller.ts";
import { Accounts } from "../accounts/service.ts";
import { Sessions } from "../sessions/service.ts";

// Only a bearer authenticated by the MCP middleware can own a subscription. Two
// tokens of one account must not be able to rotate each other's signing keys.
const credentialOf = Effect.gen(function* () {
  const caller = yield* Effect.serviceOption(CurrentCaller);
  const credential = Option.getOrUndefined(caller)?.credential;
  if (!credential)
    return yield* new McpSchema.Forbidden({ message: "An account credential is required" });
  return credential;
});

// Only public unicast IPv4 pins. Exclude special-purpose, documentation,
// benchmarking, multicast and reserved ranges, including shared address space.
const excluded = new BlockList();
for (const [base, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  excluded.addSubnet(base, prefix);
}

/** Comma-separated https://host/path=IPv4 pairs. A bad entry disables the whole list. */
const configured = (value: string) => {
  const callbacks = new Set<string>();
  const pins = new Map<string, string>();
  for (const entry of value.split(",")) {
    const [href, address, extra] = entry.trim().split("=");
    const url = URL.parse(href);
    if (
      !url ||
      url.protocol !== "https:" ||
      url.origin + url.pathname !== href ||
      !/^[a-z0-9.-]+$/.test(url.hostname) ||
      isIPv4(url.hostname) ||
      extra !== undefined ||
      !isIPv4(address) ||
      excluded.check(address) ||
      (pins.has(url.hostname) && pins.get(url.hostname) !== address)
    ) {
      return undefined;
    }
    callbacks.add(href);
    pins.set(url.hostname, address);
  }
  return { callbacks, pins };
};

/** Provide at event registration, not to the server's other HTTP clients. */
export const webhooks = Layer.unwrap(
  Effect.gen(function* () {
    const value = yield* Config.String("APERTURE_CONTROL_MCP_WEBHOOKS").pipe(
      Config.withDefault(""),
      Effect.orDie,
    );
    if (value.trim() === "") return Layer.empty;
    const allowed = configured(value);
    if (!allowed) {
      yield* Effect.logWarning("Invalid APERTURE_CONTROL_MCP_WEBHOOKS; webhooks disabled");
      return Layer.empty;
    }

    // Node's https.request does not follow redirects. Resolve only through the
    // operator's pins, preserving the original hostname for Host, SNI and TLS.
    const client = NodeHttpClient.layerNodeHttpOptions({
      rejectUnauthorized: true,
      lookup(host, options, done) {
        const address = allowed.pins.get(host);
        if (!address) return done(new Error("No webhook address"), []);
        if (options.all) return done(null, [{ address, family: 4 }]);
        done(null, address, 4);
      },
    });
    const guard = Layer.succeed(McpServer.CallbackGuard, {
      check: (url) =>
        allowed.callbacks.has(url.href)
          ? Effect.void
          : Effect.fail(new McpServer.CallbackRejected({ message: "Callback not allowed" })),
    });
    const accounts = yield* Accounts;
    const sessions = yield* Sessions;
    const principal = Effect.gen(function* () {
      const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
      if (Option.isNone(Option.flatMap(request, bearerOf))) {
        return yield* new McpSchema.Forbidden({ message: "Webhooks require a bearer token" });
      }
      const { kind, id } = yield* credentialOf;
      return `${kind}:${id}`;
    });
    // Run before verification and for each delivery, including retries. The request
    // context identifies the grant, not the access token that happened to start it.
    const authorize = Effect.fn(function* (name: string, args: Readonly<Record<string, unknown>>) {
      const denied = () => new McpSchema.Forbidden({ message: "Browser event access denied" });
      const sessionId = args["session_id"];
      if (name !== "aperture.browser" || typeof sessionId !== "string" || !sessionId)
        return yield* denied();
      const caller = yield* accounts.revalidate(yield* credentialOf).pipe(Effect.mapError(denied));
      if (!covers(caller.scopes, "sessions:write")) return yield* denied();
      yield* sessions.placed(caller, sessionId).pipe(Effect.mapError(denied));
    });
    return McpServer.layerEventWebhooks({ principal, authorize }).pipe(
      Layer.provide([guard, client]),
    );
  }),
);
