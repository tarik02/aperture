import { type Caller, CurrentCaller, type Scope } from "@aperture-browser/control-api";
import * as McpSchema from "effect/ai/McpSchema";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { withScope } from "../accounts/caller.ts";
import type { Unauthorized } from "../errors.ts";
import type { SessionsShape } from "../sessions/service.ts";

// Every request is told its caller before a tool or event runs.
export const anyone = Effect.serviceOption(CurrentCaller).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.die("a tool was called by nobody"),
      onSome: Effect.succeed,
    }),
  ),
);
export const calling = (scope: Scope) => Effect.flatMap(anyone, withScope(scope));

/** A stream can outlive the caller's token or their membership in a workspace. */
export class EventAccess extends Context.Service<
  EventAccess,
  {
    readonly revalidate: Effect.Effect<Caller, Unauthorized>;
  }
>()("@aperture-browser/control/EventAccess") {}

const access = Effect.gen(function* () {
  const request = yield* Effect.serviceOption(EventAccess);
  if (Option.isNone(request)) {
    return yield* Effect.die("an event was requested by nobody");
  }
  return request.value;
});

/** A poll uses the authenticated request. A long-lived stream checks again on
 * reconnect and before each notice, and a webhook whenever it is sent something. */
export const watching = (who: Effect.Effect<Caller, Unauthorized>) =>
  who.pipe(
    Effect.flatMap(withScope("sessions:write")),
    Effect.catchTags({
      Unauthorized: () =>
        Effect.fail(new McpSchema.Forbidden({ message: "Authentication expired" })),
      Forbidden: ({ message }) => Effect.fail(new McpSchema.Forbidden({ message })),
    }),
  );

export const pollCaller = watching(anyone);
export const streamCaller = watching(Effect.flatMap(access, ({ revalidate }) => revalidate));

/** Ownership and token resources are checked by get. Only opening a runner connection
 * needs to know which node the session is on. */
export const reaching = (sessions: SessionsShape, caller: Caller, sessionId: string) =>
  sessions
    .get(caller, sessionId)
    .pipe(
      Effect.catchTag("SessionNotFound", () =>
        Effect.fail(new McpSchema.Forbidden({ message: "Session access ended" })),
      ),
    );
