import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

export type PagePause = "hidden" | "offline";

export type PageActivity =
  | { readonly _tag: "Active"; readonly stale: boolean }
  | { readonly _tag: "Paused"; readonly reason: PagePause };

type Signal =
  | { readonly _tag: "Visibility" }
  | { readonly _tag: "Freeze" }
  | { readonly _tag: "Resume" }
  | { readonly _tag: "PageShow"; readonly persisted: boolean }
  | { readonly _tag: "Online" }
  | { readonly _tag: "Offline" };

type Phase =
  | { readonly _tag: "Active"; readonly stale: boolean }
  | { readonly _tag: "Hiding" }
  | { readonly _tag: "Paused"; readonly reason: PagePause };

type AccumState = {
  readonly hiddenAt: number | undefined;
  readonly wasPaused: boolean;
};

type AccumStep = readonly [AccumState, ReadonlyArray<Phase>];

/** Emits whenever the document's visibility changes (`true` when visible). */
export const visibilityChanges: Stream.Stream<boolean> = Stream.suspend(() =>
  typeof document === "undefined"
    ? Stream.empty
    : Stream.fromEventListener(document, "visibilitychange").pipe(
        Stream.map(() => document.visibilityState !== "hidden"),
      ),
);

const signals: Stream.Stream<Signal> = Stream.suspend(() =>
  typeof window === "undefined" || typeof document === "undefined"
    ? Stream.empty
    : Stream.mergeAll(
        [
          Stream.fromEventListener(document, "visibilitychange").pipe(
            Stream.as<Signal>({ _tag: "Visibility" }),
          ),
          Stream.fromEventListener(document, "freeze").pipe(Stream.as<Signal>({ _tag: "Freeze" })),
          Stream.fromEventListener(document, "resume").pipe(Stream.as<Signal>({ _tag: "Resume" })),
          Stream.fromEventListener(window, "pagehide").pipe(Stream.as<Signal>({ _tag: "Freeze" })),
          Stream.fromEventListener<PageTransitionEvent>(window, "pageshow").pipe(
            Stream.map((event): Signal => ({ _tag: "PageShow", persisted: event.persisted })),
          ),
          Stream.fromEventListener(window, "offline").pipe(Stream.as<Signal>({ _tag: "Offline" })),
          Stream.fromEventListener(window, "online").pipe(Stream.as<Signal>({ _tag: "Online" })),
        ],
        { concurrency: "unbounded" },
      ),
);

/**
 * Tracks whether the page is active or should pause background work: pauses immediately on
 * `offline`, `freeze`, or `pagehide`, and after `hiddenGrace` while hidden. Emits `Active`
 * on return, with `stale: true` when restored from BFCache or hidden longer than
 * `hiddenGrace` (catching OS-frozen timers).
 */
export const pageActivity = (hiddenGrace: Duration.Input): Stream.Stream<PageActivity> =>
  Stream.suspend(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return Stream.empty;
    }
    const grace = Duration.fromInputUnsafe(hiddenGrace);
    const graceMs = Duration.toMillis(grace);
    const initial: Signal =
      navigator.onLine === false
        ? { _tag: "Offline" }
        : document.visibilityState === "hidden"
          ? { _tag: "Visibility" }
          : { _tag: "Resume" };

    return Stream.concat(Stream.make(initial), signals).pipe(
      Stream.mapAccumEffect(
        (): AccumState => ({
          hiddenAt: undefined,
          wasPaused: false,
        }),
        (state, signal) =>
          Effect.map(Clock.currentTimeMillis, (now): AccumStep => {
            if (signal._tag === "Offline" || navigator.onLine === false) {
              return [
                { hiddenAt: state.hiddenAt, wasPaused: true },
                [{ _tag: "Paused", reason: "offline" }],
              ];
            }
            if (signal._tag === "Freeze") {
              return [
                { hiddenAt: state.hiddenAt ?? now, wasPaused: true },
                [{ _tag: "Paused", reason: "hidden" }],
              ];
            }
            if (document.visibilityState === "hidden") {
              const hiddenAt = state.hiddenAt ?? now;
              return [
                { hiddenAt, wasPaused: state.wasPaused },
                [state.wasPaused ? { _tag: "Paused", reason: "hidden" } : { _tag: "Hiding" }],
              ];
            }
            const stale =
              (signal._tag === "PageShow" && signal.persisted) ||
              (state.hiddenAt !== undefined && now - state.hiddenAt >= graceMs);
            return [{ hiddenAt: undefined, wasPaused: false }, [{ _tag: "Active", stale }]];
          }),
      ),
      Stream.switchMap((phase): Stream.Stream<PageActivity> => {
        switch (phase._tag) {
          case "Active":
          case "Paused":
            return Stream.make(phase);
          case "Hiding":
            return Stream.fromEffect(
              Effect.sleep(grace).pipe(
                Effect.as<PageActivity>({ _tag: "Paused", reason: "hidden" }),
              ),
            );
        }
      }),
    );
  });
