import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  createContext,
  createElement,
  type DependencyList,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

export type DefaultServices = HttpClient.HttpClient;

const defaultRuntime: ManagedRuntime.ManagedRuntime<DefaultServices, never> = ManagedRuntime.make(
  Layer.mergeAll(FetchHttpClient.layer, Layer.succeed(HttpClient.TracerPropagationEnabled, false)),
);
// Warm cachedContext synchronously so the first runFork runs immediately within user gestures.
defaultRuntime.runSync(Effect.void);

const RuntimeContext =
  createContext<ManagedRuntime.ManagedRuntime<DefaultServices, never>>(defaultRuntime);

export interface RuntimeProviderProps<R = DefaultServices> {
  readonly runtime: ManagedRuntime.ManagedRuntime<R, never>;
  readonly children?: ReactNode;
}

/** Provides a `ManagedRuntime` for `useFork`, `useStream`, and `useEffectCallback` below. */
export function RuntimeProvider<R = DefaultServices>({
  runtime,
  children,
}: RuntimeProviderProps<R>) {
  useEffect(() => {
    if (runtime.cachedContext === undefined) {
      const fiber = Effect.runFork(runtime.contextEffect);
      return () => fiber.interruptUnsafe();
    }
    return undefined;
  }, [runtime]);

  return createElement(
    RuntimeContext.Provider,
    { value: runtime as unknown as ManagedRuntime.ManagedRuntime<DefaultServices, never> },
    children,
  );
}

/** Returns the nearest `ManagedRuntime`, falling back to a default fetch runtime when unprovided. */
export function useRuntime<R = DefaultServices>(): ManagedRuntime.ManagedRuntime<R, never> {
  return useContext(RuntimeContext) as unknown as ManagedRuntime.ManagedRuntime<R, never>;
}

/**
 * Forks a scoped Effect on the nearest `ManagedRuntime` while the component is mounted,
 * restarting when `deps` change and returning `undefined` to skip. Interrupts the fiber and
 * closes its scope on cleanup.
 */
export function useFork<R = DefaultServices>(
  effect: () => Effect.Effect<unknown, never, R | Scope.Scope> | undefined,
  deps: DependencyList,
): void {
  const runtime = useRuntime<Exclude<R, Scope.Scope>>();

  useEffect(() => {
    const program = effect();
    if (program === undefined) {
      return undefined;
    }
    const scope = Scope.makeUnsafe();
    const fiber = runtime.runFork(Scope.provide(program, scope));
    return () => {
      fiber.interruptUnsafe();
      runtime.runFork(Scope.close(scope, Exit.void));
    };
    // Callers pass the dependencies controlling when the forked Effect restarts.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, ...deps]);
}

/** Subscribes to an Effect Stream for the component's lifetime, using the latest handler. */
export function useStream<A, E, R = DefaultServices>(
  make: () => Stream.Stream<A, E, R> | undefined,
  onValue: (value: A) => void,
  deps: DependencyList,
): void {
  const handle = useEffectEvent(onValue);
  useFork<R>(() => {
    const stream = make();
    return stream === undefined
      ? undefined
      : Effect.ignore(Stream.runForEach(stream, (value) => Effect.sync(() => handle(value))));
  }, deps);
}

export interface UseEffectCallbackOptions<E = unknown> {
  /** Whether a new fiber interrupts any still-running fiber first, or runs alongside them. */
  readonly mode?: "parallel" | "latest";
  readonly onError?: (cause: Cause.Cause<E>) => void;
}

export interface ForkControl<E = unknown, R = DefaultServices> {
  readonly pending: boolean;
  readonly fork: <A, E2 extends E>(effect: Effect.Effect<A, E2, R>) => Fiber.Fiber<A, E2>;
  readonly run: <A, E2 extends E>(effect: Effect.Effect<A, E2, R>) => Promise<Exit.Exit<A, E2>>;
  readonly cancel: () => void;
}

export type EffectCallback<Args extends readonly unknown[], A = unknown, E = unknown> = ((
  ...args: Args
) => Fiber.Fiber<A, E>) & {
  readonly pending: boolean;
  readonly run: (...args: Args) => Promise<Exit.Exit<A, E>>;
  readonly cancel: () => void;
};

/**
 * Forks Effect fibers on the nearest `ManagedRuntime` for user-triggered actions: every
 * fiber starts synchronously (preserving user gestures before the first yield) and is
 * interrupted on unmount.
 */
export function useForkCallback<E = unknown, R = DefaultServices>(
  options: UseEffectCallbackOptions<E> = {},
): ForkControl<E, R> {
  const runtime = useRuntime<R>();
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
      effect: Effect.Effect<A, E2, R>,
      onSettled?: (exit: Exit.Exit<A, E2>) => void,
    ): Fiber.Fiber<A, E2> => {
      if (mode === "latest") {
        cancel();
      }
      const fiber = runtime.runFork(effect);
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
    [cancel, mode, runtime],
  );

  const fork = useCallback(
    <A, E2 extends E>(effect: Effect.Effect<A, E2, R>) => launch(effect),
    [launch],
  );

  const run = useCallback(
    <A, E2 extends E>(effect: Effect.Effect<A, E2, R>) =>
      new Promise<Exit.Exit<A, E2>>((resolve) => {
        launch(effect, resolve);
      }),
    [launch],
  );

  return { pending: active > 0, fork, run, cancel };
}

/**
 * Returns a callback that forks the Effect `callback` builds on the nearest `ManagedRuntime`,
 * exposing `pending`, `run` (resolving to `Exit`), and `cancel`.
 */
export function useEffectCallback<
  Args extends readonly unknown[],
  A,
  E = never,
  R = DefaultServices,
>(
  callback: (...args: Args) => Effect.Effect<A, E, R>,
  options: UseEffectCallbackOptions<E> = {},
): EffectCallback<Args, A, E> {
  const build = useEffectEvent(callback);
  const { pending, fork, run, cancel } = useForkCallback<E, R>(options);

  return useMemo(
    () =>
      Object.assign((...args: Args) => fork(build(...args)), {
        pending,
        run: (...args: Args) => run(build(...args)),
        cancel,
      }),
    [fork, run, cancel, pending],
  );
}
