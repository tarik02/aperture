import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  type DependencyList,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

export interface UseForkOptions<E = unknown> {
  /** Whether a new fiber interrupts any still-running fiber first, or runs alongside them. */
  readonly mode?: "parallel" | "latest";
  readonly onError?: (cause: Cause.Cause<E>) => void;
}

export interface ForkControl<E = unknown> {
  readonly pending: boolean;
  readonly fork: <A, E2 extends E>(effect: Effect.Effect<A, E2>) => Fiber.Fiber<A, E2>;
  readonly run: <A, E2 extends E>(effect: Effect.Effect<A, E2>) => Promise<Exit.Exit<A, E2>>;
  readonly cancel: () => void;
}

/**
 * Forks Effect fibers scoped to the component's lifetime: every fiber starts synchronously
 * (keeping user gestures alive before the first yield) and is interrupted on unmount.
 */
export function useFork<E = unknown>(options: UseForkOptions<E> = {}): ForkControl<E> {
  const mode = options.mode ?? "parallel";
  const onError = useEffectEvent((cause: Cause.Cause<E>) => options.onError?.(cause));
  const fibers = useRef(new Set<Fiber.Fiber<unknown, unknown>>());
  const mounted = useRef(true);
  const [active, setActive] = useState(0);

  useEffect(() => {
    mounted.current = true;
    const running = fibers.current;
    return () => {
      mounted.current = false;
      for (const fiber of running) {
        fiber.interruptUnsafe();
      }
      running.clear();
    };
  }, []);

  const cancel = useCallback(() => {
    for (const fiber of fibers.current) {
      fibers.current.delete(fiber);
      fiber.interruptUnsafe();
    }
  }, []);

  const launch = useCallback(
    <A, E2 extends E>(
      effect: Effect.Effect<A, E2>,
      onSettled?: (exit: Exit.Exit<A, E2>) => void,
    ): Fiber.Fiber<A, E2> => {
      if (mode === "latest") {
        cancel();
      }
      const fiber = Effect.runFork(effect);
      fibers.current.add(fiber);
      let settled = false;
      let counted = false;
      fiber.addObserver((exit) => {
        settled = true;
        fibers.current.delete(fiber);
        if (counted && mounted.current) {
          setActive((count) => Math.max(0, count - 1));
        }
        if (mounted.current && Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
          onError(exit.cause);
        }
        onSettled?.(exit);
      });
      if (!settled) {
        counted = true;
        if (mounted.current) {
          setActive((count) => count + 1);
        }
      }
      return fiber;
    },
    [cancel, mode],
  );

  const fork = useCallback(
    <A, E2 extends E>(effect: Effect.Effect<A, E2>) => launch(effect),
    [launch],
  );

  const run = useCallback(
    <A, E2 extends E>(effect: Effect.Effect<A, E2>) =>
      new Promise<Exit.Exit<A, E2>>((resolve) => {
        launch(effect, resolve);
      }),
    [launch],
  );

  return { pending: active > 0, fork, run, cancel };
}

/**
 * Runs an Effect inside a Scope tied to the component mount and dependency list,
 * interrupting the fiber and closing the Scope cleanly on cleanup.
 */
export function useEffectRun(
  make: () => Effect.Effect<void, never, Scope.Scope>,
  deps: DependencyList,
) {
  useEffect(() => {
    const scope = Scope.makeUnsafe();
    const fiber = Effect.runFork(Scope.provide(make(), scope));
    return () => {
      fiber.interruptUnsafe();
      Effect.runFork(Scope.close(scope, Exit.void));
    };
    // Callers supply the reactive dependencies for when the scoped Effect restarts.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Subscribes to an Effect Stream for the component's lifetime, using the latest handler. */
export function useStream<A, E>(
  make: () => Stream.Stream<A, E>,
  onValue: (value: A) => void,
  deps: DependencyList,
) {
  const handle = useEffectEvent(onValue);
  useEffectRun(
    () => Effect.ignore(Stream.runForEach(make(), (value) => Effect.sync(() => handle(value)))),
    deps,
  );
}
