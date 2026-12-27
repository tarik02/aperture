import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { isSqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";
import { pollCaller, reaching, streamCaller } from "./caller.ts";
import type { SessionsShape } from "../sessions/service.ts";
import { BROWSER_EVENT, BrowserFilter, BrowserNotice } from "./schemas.ts";
import type { BrowserSubscription, RunnerEvents } from "./service.ts";

type Item = McpServer.EventStreamItem<BrowserNotice>;
type Feed = Stream.Stream<Item, McpServer.EventError>;
const backoff = [250, 1000, 4000];

/** The active frame alone doesn't prove the connection works. Only reset the
 * retry budget once a real frame (including a heartbeat) passes authorization. */
const follow = (
  first: BrowserSubscription,
  check: Effect.Effect<void, McpSchema.Forbidden>,
  reconnect: (cursor: string | null) => ReturnType<RunnerEvents["stream"]>,
): Feed => {
  let cursor = first.cursor;
  let failures = 0;
  // The stores die on SQL errors. Hold this frame only for a transient outage;
  // a denial or a defect in the program must not spend the retry budget.
  const authorized = check.pipe(
    Effect.catchCauseFilter(
      Cause.findDefect,
      Effect.fnUntraced(function* (defect, cause) {
        if (!isSqlError(defect) || !defect.isRetryable) {
          return yield* Effect.failCause(cause);
        }
        yield* Effect.logWarning("Retrying browser event authorization", cause);
        return yield* defect;
      }),
    ),
    Effect.retry({ while: isSqlError, schedule: Schedule.exponential("1 second"), times: 9 }),
    Effect.catchTag("SqlError", Effect.die),
  );
  const checked = (items: Feed) =>
    items.pipe(
      Stream.tap((item) =>
        Effect.gen(function* () {
          yield* authorized;
          failures = 0;
          if (item._tag !== "Error") {
            cursor = item.cursor;
          }
        }),
      ),
      // A proxy can close a healthy runner's response without an error.
      Stream.concat(
        Stream.failSync(() => new McpSchema.InternalError({ message: "The runner disconnected" })),
      ),
    );
  const reopen = Effect.gen(function* () {
    const resumed = yield* reconnect(cursor);
    cursor = resumed.cursor;
    const position: Item = { _tag: resumed.truncated ? "Gap" : "Position", cursor };
    return Stream.concat(Stream.succeed(position), checked(resumed.items));
  });
  const retry = (feed: Feed): Feed =>
    feed.pipe(
      Stream.catchTag("InternalError", (error) => {
        const delay = backoff[failures++];
        if (delay === undefined) {
          return Stream.fail(error);
        }
        return retry(Stream.unwrap(reopen.pipe(Effect.delay(delay))));
      }),
    );
  return retry(checked(first.items)).pipe(
    Stream.catchCauseIf(Cause.hasDies, (cause) =>
      Stream.fromEffect(
        Effect.logError("Browser event stream failed", cause).pipe(
          Effect.andThen(
            Effect.fail(new McpSchema.InternalError({ message: "The event stream failed" })),
          ),
        ),
      ),
    ),
  );
};

export const browserEvents = (runner: RunnerEvents, sessions: SessionsShape) => {
  const check = Effect.fn("BrowserEvents.check")(function* (sessionId: string) {
    yield* reaching(sessions, yield* streamCaller, sessionId);
  });
  return McpServer.event({
    name: BROWSER_EVENT,
    description:
      "Live changes in one running session. Filter by tab or kind. Start without a cursor for future changes only. Read the tab for current content; notices carry no URLs or titles.",
    parameters: BrowserFilter,
    payload: BrowserNotice,
    poll: Effect.fn(function* (args, request) {
      return yield* runner.poll(yield* pollCaller, args, request);
    }),
    stream: Effect.fn(function* (args, request) {
      const first = yield* runner.stream(yield* streamCaller, args, request);
      const reconnect = Effect.fn(function* (cursor: string | null) {
        return yield* runner.stream(yield* streamCaller, args, { cursor });
      });
      return { ...first, items: follow(first, check(args.session_id), reconnect) };
    }),
  });
};
