import * as McpProtocol from "effect/ai/McpProtocol";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";

/**
 * The protocols that have a client open a connection with `initialize`, and name it in every
 * request after. They call it a session, which is something else here. A client that asks for
 * a protocol the server does not speak is given the first.
 */
export const PROTOCOLS = [
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05,
] as const;

const REMEMBERED = 5000;
/**
 * How many connections the MCP server keeps before it drops the one that was idle longest.
 * It is twice what is remembered of them here, in the same order: what is remembered is
 * there, and one that is not remembered any more is opened again.
 */
export const KEPT = 2 * REMEMBERED;

/** The headers a connection is named in, and its protocol. */
const CONNECTION = "mcp-session-id";
const PROTOCOL = "mcp-protocol-version";

/**
 * What a client knows its connection by: the protocol that was agreed on, which is all that
 * another control plane has to know to go on with it, and the server's own random name for
 * it, which tells it from other clients' connections. It gives no rights: who calls is asked
 * of every request.
 */
const ConnectionId = Schema.TemplateLiteralParser([
  Schema.Literals(PROTOCOLS.map(({ protocolVersion }) => protocolVersion)),
  ".",
  Schema.String.check(Schema.isUUID(4)),
]);
type ConnectionId = typeof ConnectionId.Type;
const decodeId = Schema.decodeUnknownOption(ConnectionId);

/** The MCP server as it answers a request, before anything here. */
class Server extends Context.Service<
  Server,
  Effect.Effect<HttpServerResponse.HttpServerResponse, Types.unhandled>
>()("@aperture-browser/control/McpConnections/Server") {}

/**
 * Opens a connection for a client that opened its own at another control plane, or before
 * this one was started, and tells the server's name for it. What the client said of itself
 * and what it can be asked is not known here. No tool reads the one, and none can use the
 * other: a client's answer may come to another control plane than the one that asked.
 */
const open = Effect.fn("McpConnections.open")(function* ([protocolVersion]: ConnectionId) {
  const server = yield* Server;
  const opened = yield* Deferred.make<string>();
  const initialize = HttpClientRequest.post("/").pipe(
    HttpClientRequest.accept("application/json, text/event-stream"),
    HttpClientRequest.bodyJsonUnsafe({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "unknown", version: "unknown" },
      },
    }),
  );
  // The server names a connection as its answer is sent, on the answer of whichever request
  // is handled: this one is handled apart from the client's.
  yield* HttpEffect.toHandled(server, (_request, response) =>
    Effect.fromOption(Headers.get(response.headers, CONNECTION)).pipe(
      Effect.orDie,
      Effect.flatMap((local) => Deferred.succeed(opened, local)),
    ),
  ).pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromClientRequest(initialize),
    ),
  );
  return yield* Deferred.await(opened);
});

/**
 * Lets a client go on with its connection at every control plane, whichever it opened it at
 * and whether that one still runs. The server knows only the connections it opened, so each
 * control plane opens one for every client that comes to it. They know nothing of each
 * other's: a cancellation that comes to a control plane its request does not run at is lost.
 */
export const anywhere = HttpRouter.middleware(
  Effect.gen(function* () {
    /** The server's own names for the connections of clients. */
    const locals = yield* Cache.make({
      capacity: REMEMBERED,
      lookup: open,
      requireServicesAt: "lookup",
    });

    /** Tells a client that opened a connection the name that is good at every control plane. */
    const renamed = Effect.fn(function* (response: HttpServerResponse.HttpServerResponse) {
      const local = response.headers[CONNECTION];
      if (local === undefined) {
        return response;
      }
      const name = `${response.headers[PROTOCOL]}.${local}`;
      const id = yield* Effect.fromOption(decodeId(name)).pipe(Effect.orDie);
      yield* Cache.set(locals, id, local);
      return HttpServerResponse.setHeader(response, CONNECTION, name);
    });

    return (handled) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const id = decodeId(request.headers[CONNECTION]);
        if (request.method !== "POST" || Option.isNone(id)) {
          // The server refuses by itself a name that is none of these.
          const response = yield* handled;
          yield* HttpEffect.appendPreResponseHandler((_request, sent) => renamed(sent));
          return response;
        }
        const local = yield* Cache.get(locals, id.value).pipe(
          Effect.provideService(Server, handled),
        );
        return yield* handled.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            request.modify({ headers: Headers.set(request.headers, CONNECTION, local) }),
          ),
        );
      });
  }),
);
