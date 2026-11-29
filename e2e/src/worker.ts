import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

let current: Scope.Closeable | undefined;

/** A scope that outlives suites within one worker and closes at the end of a test file. */
export const scope = Effect.sync(() => {
  current ??= Scope.makeUnsafe();
  return current;
});

/** Closes the worker scope, tearing down any shared processes or temp directories held in it. */
export const close = () => {
  const open = current;
  current = undefined;
  return open === undefined ? Promise.resolve() : Effect.runPromise(Scope.close(open, Exit.void));
};
