import type { Caller } from "@aperture-browser/control-api";
import * as McpSchema from "effect/ai/McpSchema";
import type * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import {
  BROWSER_EVENT,
  BrowserKind,
  TabNumber,
  type BrowserFilter,
  type BrowserNotice,
} from "./schemas.ts";
import type { NodeUnreachable, NodeRefused } from "../errors.ts";
import type { RunnerEvents, SessionToolError } from "./service.ts";

interface BrowserRequest extends McpServer.EventPollRequest {
  readonly name: typeof BROWSER_EVENT;
  readonly arguments: Omit<BrowserFilter, "session_id">;
}

// The session is implicit on a runner. Never take its identity from a payload.
const Occurrence = Schema.Struct({
  ...McpSchema.EventOccurrence.fields,
  name: Schema.Literal(BROWSER_EVENT),
  data: Schema.Struct({ tab: Schema.NullOr(TabNumber), kind: Schema.String }),
});
const Cursor = Schema.NullOr(Schema.String);
const Page = Schema.Struct({
  events: Schema.Array(Occurrence),
  cursor: Cursor,
  truncated: Schema.Boolean,
  hasMore: Schema.Boolean,
  nextPollMs: Schema.Natural,
});
const Problem = Schema.Struct({ error: McpSchema.McpErrorBase });
const Frame = Schema.Union([
  // The final response completes the POST; only notifications have a method.
  Schema.Struct({
    method: Schema.optional(Schema.Never),
    result: Schema.Struct({ resultType: Schema.Literal("complete") }),
  }),
  Schema.Struct({
    method: Schema.Literal("notifications/events/active"),
    params: Schema.Struct({ cursor: Cursor, truncated: Schema.Boolean }),
  }),
  Schema.Struct({
    method: Schema.Literal("notifications/events/event"),
    params: Schema.Struct({ ...Occurrence.fields, cursor: Cursor }),
  }),
  Schema.Struct({
    method: Schema.Literal("notifications/events/heartbeat"),
    params: Schema.Struct({ cursor: Cursor }),
  }),
  Schema.Struct({
    method: Schema.Literals(["notifications/events/error", "notifications/events/terminated"]),
    params: Problem,
  }),
]);

const incompatible = () =>
  new McpSchema.Unsupported({
    message: "The runner returned an incompatible browser event response",
  });
const failed = () =>
  new McpSchema.InternalError({ message: "Cannot read events from this session's runner" });

// An older control plane advances past kinds it does not advertise.
const known = Schema.is(BrowserKind);
const identify = (session_id: string, event: typeof Occurrence.Type) =>
  known(event.data.kind)
    ? {
        eventId: event.eventId,
        timestamp: event.timestamp,
        data: { kind: event.data.kind, tab: event.data.tab, session_id },
      }
    : undefined;

type Item = McpServer.EventStreamItem<BrowserNotice>;
const relay = (
  sessionId: string,
  frame: typeof Frame.Type,
): Effect.Effect<Item, McpServer.EventError> => {
  switch (frame.method) {
    case undefined:
      return Effect.fail(new McpSchema.Unsupported({ message: "The browser event source ended" }));
    case "notifications/events/event": {
      const event = identify(sessionId, frame.params);
      if (!event) {
        return Effect.succeed({ _tag: "Position", cursor: frame.params.cursor });
      }
      return Effect.succeed({
        _tag: "Event",
        cursor: frame.params.cursor,
        ...event,
      });
    }
    case "notifications/events/heartbeat":
      return Effect.succeed({ _tag: "Position", cursor: frame.params.cursor });
    case "notifications/events/active":
      return Effect.succeed({
        _tag: frame.params.truncated ? "Gap" : "Position",
        cursor: frame.params.cursor,
      });
    case "notifications/events/error":
      return Effect.succeed({ _tag: "Error", error: refusal(frame.params.error.code) });
    case "notifications/events/terminated":
      return Effect.fail(refusal(frame.params.error.code));
  }
};

type Send = (
  caller: Caller,
  sessionId: string,
  method: "events/poll" | "events/stream",
  params: BrowserRequest,
) => Effect.Effect<HttpClientResponse, SessionToolError>;

// A gateway refusal has an HTTP status; a runner refusal has a JSON-RPC code.
// Relay the category without forwarding arbitrary error text from the node.
function refusal(code: number): McpServer.EventError {
  switch (code) {
    case 400:
    case McpSchema.INVALID_PARAMS_ERROR_CODE:
      return new McpSchema.InvalidParams({ message: "Invalid browser event parameters" });
    case 401:
    case 403:
    case McpSchema.FORBIDDEN_ERROR_CODE:
      return new McpSchema.Forbidden({ message: "Session access ended" });
    case 409:
      return new McpSchema.Unsupported({
        message: "Resume the session before following live events",
      });
    case 404:
    case McpSchema.UNSUPPORTED_ERROR_CODE:
    case McpSchema.METHOD_NOT_FOUND_ERROR_CODE:
    case McpSchema.UNSUPPORTED_PROTOCOL_VERSION_ERROR_CODE:
      return new McpSchema.Unsupported({ message: "This runner does not offer browser events" });
    case McpSchema.NOT_FOUND_ERROR_CODE:
      return new McpSchema.NotFound({ message: "No such browser event" });
    case 429:
    case McpSchema.RESOURCE_EXHAUSTED_ERROR_CODE:
      return new McpSchema.ResourceExhausted({ message: "Browser event limit reached" });
    default:
      return failed();
  }
}

const decodeResponse = Schema.decodeUnknownEffect(McpSchema.JsonRpcResponse);
const decodePage = Schema.decodeUnknownEffect(Page);
const result = Effect.fn(function* (response: HttpClientResponse, sessionId: string) {
  // The gateway can refuse a session before the request reaches MCP. Its
  // response is plain text, not a malformed JSON-RPC envelope.
  if (
    response.status !== 200 &&
    !response.headers["content-type"]?.startsWith("application/json")
  ) {
    yield* Stream.runDrain(response.stream).pipe(Effect.mapError(failed));
    return yield* refusal(response.status);
  }
  const answer: McpSchema.JsonRpcResponse = yield* response.json.pipe(
    Effect.flatMap(decodeResponse),
    Effect.tapError((error) =>
      Effect.logWarning("Cannot decode browser event response", {
        sessionId,
        status: response.status,
        reason: error._tag,
      }),
    ),
    Effect.mapError((error) => {
      if (response.status !== 200) {
        return refusal(response.status);
      }
      return error._tag === "SchemaError" ? incompatible() : failed();
    }),
  );
  if (answer.error !== undefined) {
    return yield* refusal(answer.error.code);
  }
  if (response.status !== 200) {
    return yield* refusal(response.status);
  }
  return answer.result;
});

export const runnerEvents = (send: Send): RunnerEvents => {
  const open = Effect.fn("RunnerEvents.open")(function* (
    caller: Caller,
    method: "events/poll" | "events/stream",
    { session_id, ...filters }: BrowserFilter,
    request: McpServer.EventPollRequest,
  ) {
    const report = (error: NodeUnreachable | NodeRefused) =>
      Effect.logWarning("Runner event request failed", {
        node: error.node,
        sessionId: session_id,
        method,
        reason: error._tag,
      }).pipe(Effect.andThen(Effect.fail(failed())));
    return yield* send(caller, session_id, method, {
      name: BROWSER_EVENT,
      arguments: filters,
      ...request,
    }).pipe(
      Effect.catchTags({
        Forbidden: ({ message }) => Effect.fail(new McpSchema.Forbidden({ message })),
        SessionNotFound: () => Effect.fail(new McpSchema.NotFound({ message: "No such session" })),
        SessionHasNoNode: () =>
          Effect.fail(new McpSchema.Unsupported({ message: "The session has no node" })),
        NodeUnreachable: report,
        NodeRefused: report,
      }),
    );
  });
  return {
    poll: Effect.fn(function* (caller, args, request) {
      const response = yield* open(caller, "events/poll", args, request);
      const page = yield* decodePage(yield* result(response, args.session_id)).pipe(
        Effect.tapError(() =>
          Effect.logWarning("Invalid event page", { sessionId: args.session_id }),
        ),
        Effect.mapError(incompatible),
      );
      const events = page.events
        .map((event) => identify(args.session_id, event))
        .filter((event) => event !== undefined);
      return { ...page, events };
    }),
    stream: Effect.fn(function* (caller, args, request) {
      const response = yield* open(caller, "events/stream", args, request);
      if (
        response.status !== 200 ||
        !response.headers["content-type"]?.startsWith("text/event-stream")
      ) {
        yield* result(response, args.session_id);
        return yield* incompatible();
      }
      const frames = response.stream.pipe(
        Stream.decodeText(),
        Stream.pipeThroughChannel(Sse.decodeDataSchema(Frame)),
        Stream.map((frame) => frame.data),
        Stream.tapError((error) =>
          Effect.logWarning("Cannot read browser event stream", {
            sessionId: args.session_id,
            reason: error._tag,
          }),
        ),
        Stream.mapError((error) => {
          switch (error._tag) {
            case "SseError":
            case "SchemaError":
              return incompatible();
            case "HttpClientError":
            case "Retry":
              return failed();
          }
        }),
      );
      const [first, rest] = yield* Stream.peel(frames, Sink.head<typeof Frame.Type>());
      if (Option.isNone(first)) {
        return yield* failed();
      }
      if (first.value.method !== "notifications/events/active") {
        return yield* incompatible();
      }
      return {
        ...first.value.params,
        items: rest.pipe(Stream.mapEffect((frame) => relay(args.session_id, frame))),
      };
    }),
  };
};
