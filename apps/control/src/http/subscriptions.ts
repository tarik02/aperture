import * as McpSchema from "effect/ai/McpSchema";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Credential } from "../accounts/service.ts";
import { BROWSER_EVENT, BrowserFilter } from "../mcp/schemas.ts";
import { Secret } from "../subscriptions/endpoint.ts";
import type { SubscriptionsShape } from "../subscriptions/service.ts";

const PROTOCOL = "2026-07-28";
const OK = 200;
const BAD_REQUEST = 400;

const Asked = {
  _meta: Schema.Struct({
    "io.modelcontextprotocol/protocolVersion": Schema.Literal(PROTOCOL),
    "io.modelcontextprotocol/clientCapabilities": Schema.Record(Schema.String, Schema.Unknown),
  }),
  arguments: BrowserFilter,
};
const Mode = Schema.optional(Schema.Literal("webhook"));
const Subscribe = Schema.Struct({
  ...Asked,
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  maxAgeMs: Schema.optional(Schema.Natural),
  ttlMs: Schema.optional(Schema.NullOr(Schema.Natural)),
  delivery: Schema.Struct({ mode: Mode, url: Schema.String, secret: Secret }),
});
const Unsubscribe = Schema.Struct({
  ...Asked,
  delivery: Schema.Struct({ mode: Mode, url: Schema.String }),
});

const decodeRequest = Schema.decodeUnknownEffect(McpSchema.JsonRpcRequest);
const decodeSubscribe = Schema.decodeUnknownEffect(Subscribe);
const decodeUnsubscribe = Schema.decodeUnknownEffect(Unsubscribe);

const invalid = ({ message }: Schema.SchemaError) =>
  Effect.fail(new McpSchema.InvalidParams({ message }));

const METHODS = ["events/subscribe", "events/unsubscribe"];

/** Whether a request to the MCP server is one of those below. */
export const isSubscribing = (request: HttpServerRequest.HttpServerRequest) =>
  request.method === "POST" && METHODS.includes(request.headers["mcp-method"] ?? "");

/**
 * Answers `events/subscribe` and `events/unsubscribe` in the MCP server's place: it keeps
 * webhook subscriptions in its memory, and here they are in the database, where they stay
 * when the control plane is started again and are the same for all of them.
 */
export const answer = Effect.fn("Mcp.subscriptions")(function* (
  subscriptions: SubscriptionsShape,
  /** Only a bearer token's; a browser's cookies own no subscription. */
  credential: Credential | undefined,
  request: HttpServerRequest.HttpServerRequest,
  version: string,
) {
  const refused = (
    id: string | number | null,
    status: number,
    { code, message, data }: { code: number; message: string; data?: unknown },
  ) =>
    HttpServerResponse.jsonUnsafe(
      { jsonrpc: "2.0", id, error: { code, message, data } },
      { status },
    );

  const read = yield* request.json.pipe(
    Effect.flatMap(decodeRequest),
    Effect.asSome,
    Effect.catchTag(["HttpServerError", "SchemaError"], () => Effect.succeedNone),
  );
  if (Option.isNone(read)) {
    const error = new McpSchema.InvalidRequest({ message: "Invalid events request" });
    return refused(null, BAD_REQUEST, error);
  }
  const { id, method, params } = read.value;
  // What the proxies on the way routed by has to be what is asked for.
  const { headers } = request;
  if (
    headers["mcp-method"] !== method ||
    headers["mcp-protocol-version"] !== PROTOCOL ||
    headers["mcp-name"] !== params?.["name"]
  ) {
    return refused(id, BAD_REQUEST, {
      code: McpSchema.HEADER_MISMATCH_ERROR_CODE,
      message: "The MCP headers are not those of the request",
    });
  }

  const answered = Effect.gen(function* () {
    if (params?.["name"] !== BROWSER_EVENT) {
      return yield* new McpSchema.NotFound({ message: "No such event", data: { kind: "event" } });
    }
    if (credential === undefined) {
      return yield* new McpSchema.Forbidden({
        message: "Webhooks require an account bearer token",
      });
    }
    if (method === "events/unsubscribe") {
      const { arguments: filter, delivery } = yield* decodeUnsubscribe(params).pipe(
        Effect.catchTag("SchemaError", invalid),
      );
      yield* subscriptions.unsubscribe(credential, { filter, url: delivery.url });
      return {};
    }
    const asked = yield* decodeSubscribe(params).pipe(Effect.catchTag("SchemaError", invalid));
    return yield* subscriptions.subscribe(credential, {
      filter: asked.arguments,
      url: asked.delivery.url,
      secret: asked.delivery.secret,
      cursor: asked.cursor ?? null,
      maxAgeMs: asked.maxAgeMs,
      ttlMs: asked.ttlMs,
    });
  });
  return yield* answered.pipe(
    Effect.match({
      onFailure: (error) => refused(id, OK, error),
      onSuccess: (result) =>
        HttpServerResponse.jsonUnsafe({
          jsonrpc: "2.0",
          id,
          result: {
            ...result,
            resultType: "complete",
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "aperture", version } },
          },
        }),
    }),
  );
});
