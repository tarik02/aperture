import { covers, type Caller } from "@aperture-browser/control-api";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { SessionsShape } from "../sessions/service.ts";
import { failed, name, Notice, Parameters, type RunnerEvents } from "./runner-events.ts";

/** A stream can outlive both a token and a workspace membership. */
export class Authenticate extends Context.Service<
  Authenticate,
  Effect.Effect<Caller, McpSchema.Forbidden>
>()("@aperture-browser/control/Authenticate") {}

const authorized = Effect.gen(function* () {
  const authenticate = yield* Effect.serviceOption(Authenticate);
  if (Option.isNone(authenticate)) return yield* new McpSchema.Forbidden({ message: "No caller" });
  const caller = yield* authenticate.value;
  if (!covers(caller.scopes, "sessions:write"))
    return yield* new McpSchema.Forbidden({ message: "Browser events require sessions:write" });
  return caller;
});

type Item = McpServer.EventStreamItem<typeof Notice.Type>;
type Feed = Stream.Stream<Item, McpServer.EventError>;
const backoff = [250, 1000, 4000];

export const browserEvents = (runner: RunnerEvents, sessions: SessionsShape) =>
  McpServer.event({
    name,
    description:
      "Live changes in one running session. Filter by tab or kind. Start without a cursor for future changes only. Read the tab for current content; notices carry no URLs or titles.",
    parameters: Parameters,
    payload: Notice,
    poll: Effect.fn(function* (args, request) {
      return yield* runner.poll(yield* authorized, args, request);
    }),
    stream: Effect.fn(function* (args, request) {
      const check = authorized.pipe(
        Effect.flatMap((caller) => sessions.placed(caller, args.session_id)),
        Effect.mapError(() => new McpSchema.Forbidden({ message: "Session access ended" })),
      );
      const connect = Effect.fn(function* (resume: McpServer.EventStreamRequest) {
        return yield* runner.stream(yield* authorized, args, resume);
      });
      const first = yield* connect(request);
      let cursor = first.cursor;
      // Only advance past frames that passed authorization. An EOF is not an
      // unsubscribe: a proxy can close a healthy runner's HTTP response.
      let failures = 0;
      const checked = (feed: Feed): Feed =>
        feed.pipe(
          Stream.mapEffect((item) =>
            Effect.gen(function* () {
              yield* check;
              // A real frame (including a heartbeat) proves the new stream is live.
              // Merely opening it does not: a proxy can close it right after active.
              failures = 0;
              if (item._tag !== "Error") cursor = item.cursor;
              return item;
            }),
          ),
          Stream.concat(Stream.failSync(failed)),
        );
      const reconnect = Effect.gen(function* () {
        const resumed = yield* connect({ cursor });
        cursor = resumed.cursor;
        const position: Item = { _tag: resumed.truncated ? "Gap" : "Position", cursor };
        return Stream.concat(Stream.succeed(position), checked(resumed.items));
      });
      const follow = (feed: Feed): Feed =>
        feed.pipe(
          Stream.catchDefect(() => Stream.fail(failed())),
          Stream.catchTag("InternalError", (error) => {
            const delay = backoff[failures++];
            if (delay === undefined) return Stream.fail(error);
            return follow(Stream.unwrap(reconnect.pipe(Effect.delay(delay))));
          }),
        );
      return { ...first, items: follow(checked(first.items)) };
    }),
  });
