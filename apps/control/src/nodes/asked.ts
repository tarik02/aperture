import type { Engine } from "@aperture-browser/control-api";
import type { ExecutorClient, ExecutorError } from "@aperture-browser/executor-client";
import * as Effect from "effect/Effect";
import { NodeRefused, NodeUnreachable } from "../errors.ts";
import type { Session } from "../sessions/schemas.ts";
import type { Node } from "./schemas.ts";

export const engineMismatch = (expected: Engine, reported: string) => {
  const actual = reported || "chromium";
  return actual === expected
    ? undefined
    : `expected a ${expected} profile, but the node reported ${actual}`;
};

export const checkEngine = Effect.fnUntraced(function* (
  node: Node,
  expected: Engine,
  reported: string,
) {
  const message = engineMismatch(expected, reported);
  if (message !== undefined) {
    return yield* new NodeRefused({ node: node.name, code: "failed_precondition", message });
  }
});

export const checkProfile = Effect.fnUntraced(function* (
  node: Node,
  executor: ExecutorClient,
  session: Session,
) {
  if (session.engine !== "chromium") {
    const profile = yield* executor.sessions.get(session.id).pipe(asked(node));
    yield* checkEngine(node, session.engine, profile.engine);
  }
});

/** Codes that say the node was not there to answer, and not that it answered no. */
const NOT_THERE: ReadonlySet<string> = new Set(["unavailable", "deadline_exceeded", "unknown"]);

/** What a node's executor was asked, with its failing told as the control plane tells it. */
export const asked =
  (node: Node) =>
  <A, R>(call: Effect.Effect<A, ExecutorError, R>) =>
    Effect.mapError(call, (error) =>
      NOT_THERE.has(error.code)
        ? new NodeUnreachable({ node: node.name, message: error.message })
        : new NodeRefused({ node: node.name, code: error.code, message: error.message }),
    );
