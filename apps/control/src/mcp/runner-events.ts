import type { Caller } from "@aperture-browser/control-api";
import * as McpSchema from "effect/ai/McpSchema";
import type * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type { Forbidden } from "../errors.ts";
import type { NodeError } from "../sessions/service.ts";

const Kind = Schema.Literals([
  "tab.opened",
  "tab.closed",
  "tab.navigated",
  "tab.title_changed",
  "lease.acquired",
  "lease.released",
  "download.completed",
]);
const Tab = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(0xffffffff));
export const Parameters = Schema.Struct({
  session_id: Schema.NonEmptyString,
  tab: Schema.optional(Tab),
  kind: Schema.optional(Kind),
});
export const Notice = Schema.Struct({
  session_id: Schema.String,
  tab: Schema.NullOr(Tab),
  kind: Kind,
});
export const name = "aperture.browser";
interface BrowserRequest extends McpServer.EventPollRequest {
  readonly name: typeof name;
  readonly arguments: Omit<typeof Parameters.Type, "session_id">;
}

// The session is implicit on a runner. Never take its identity from a payload.
const Occurrence = Schema.Struct({
  eventId: Schema.String,
  timestamp: Schema.String,
  data: Schema.Struct({ tab: Schema.NullOr(Tab), kind: Schema.String }),
});
const Cursor = Schema.NullOr(Schema.String);
const Poll = Schema.Struct({
  result: Schema.Struct({
    events: Schema.Array(Occurrence),
    cursor: Cursor,
    truncated: Schema.Boolean,
    hasMore: Schema.Boolean,
    nextPollMs: Schema.Natural,
  }),
});
const Frame = Schema.Union([
  Schema.Struct({ result: Schema.Struct({ resultType: Schema.Literal("complete") }) }),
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
    method: Schema.Literal("notifications/events/error"),
    params: Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  }),
  Schema.Struct({
    method: Schema.Literal("notifications/events/terminated"),
    params: Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  }),
]);
export const failed = () =>
  new McpSchema.InternalError({ message: "Cannot read events from this session's runner" });
const identify = (session_id: string, event: typeof Occurrence.Type) =>
  Schema.is(Kind)(event.data.kind)
    ? {
        eventId: event.eventId,
        timestamp: event.timestamp,
        data: { kind: event.data.kind, tab: event.data.tab, session_id },
      }
    : undefined;

type Item = McpServer.EventStreamItem<typeof Notice.Type>;
const relay = (
  sessionId: string,
  frame: typeof Frame.Type,
): Effect.Effect<Item, McpServer.EventError> => {
  if ("result" in frame)
    return Effect.fail(new McpSchema.Unsupported({ message: "The browser event source ended" }));
  switch (frame.method) {
    case "notifications/events/event": {
      const event = identify(sessionId, frame.params);
      if (!event) return Effect.succeed({ _tag: "Position", cursor: frame.params.cursor });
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
      return Effect.succeed({ _tag: "Error", error: failed() });
    case "notifications/events/terminated":
      return Effect.fail(failed());
  }
};

export interface RunnerEvents {
  readonly poll: (
    caller: Caller,
    args: typeof Parameters.Type,
    request: McpServer.EventPollRequest,
  ) => Effect.Effect<McpServer.EventPollResult<typeof Notice.Type>, McpServer.EventError>;
  readonly stream: (
    caller: Caller,
    args: typeof Parameters.Type,
    request: McpServer.EventStreamRequest,
  ) => Effect.Effect<
    McpServer.EventSubscription<typeof Notice.Type, never>,
    McpServer.EventError,
    Scope.Scope
  >;
}

type Send = (
  caller: Caller,
  sessionId: string,
  method: "events/poll" | "events/stream",
  params: BrowserRequest,
) => Effect.Effect<HttpClientResponse, Forbidden | NodeError>;
const Refusal = Schema.Struct({
  error: Schema.Struct({ code: Schema.Int, message: Schema.String }),
});
function refusal(status: number, code?: number): McpServer.EventError {
  switch (code ?? status) {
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
export const runnerEvents = (send: Send): RunnerEvents => {
  const open = Effect.fn("RunnerEvents.open")(function* (
    caller: Caller,
    method: "events/poll" | "events/stream",
    { session_id, ...filters }: typeof Parameters.Type,
    request: McpServer.EventPollRequest,
  ) {
    return yield* send(caller, session_id, method, { name, arguments: filters, ...request }).pipe(
      Effect.mapError((error) => {
        switch (error._tag) {
          case "Forbidden":
            return new McpSchema.Forbidden({ message: error.message });
          case "SessionNotFound":
            return new McpSchema.NotFound({ message: error.message });
          case "SessionHasNoNode":
            return refusal(409);
          default:
            return failed();
        }
      }),
    );
  });
  const decode = Schema.decodeUnknownEffect(Schema.Union([Refusal, Poll]));
  const result = Effect.fn(function* (response: HttpClientResponse) {
    const answer = yield* response.json.pipe(
      Effect.flatMap(decode),
      Effect.mapError(() => refusal(response.status)),
    );
    if ("error" in answer) return yield* refusal(response.status, answer.error.code);
    if (response.status !== 200) return yield* refusal(response.status);
    return answer.result;
  });
  return {
    poll: Effect.fn(function* (caller, args, request) {
      const page = yield* result(yield* open(caller, "events/poll", args, request));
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
        yield* result(response);
        return yield* failed();
      }
      const frames = response.stream.pipe(
        Stream.decodeText(),
        Stream.pipeThroughChannel(Sse.decodeDataSchema(Frame)),
        Stream.map((frame) => frame.data),
        Stream.mapError(failed),
      );
      const [first, rest] = yield* Stream.peel(frames, Sink.head<typeof Frame.Type>());
      if (
        Option.isNone(first) ||
        "result" in first.value ||
        first.value.method !== "notifications/events/active"
      )
        return yield* failed();
      return {
        ...first.value.params,
        items: rest.pipe(Stream.mapEffect((frame) => relay(args.session_id, frame))),
      };
    }),
  };
};
