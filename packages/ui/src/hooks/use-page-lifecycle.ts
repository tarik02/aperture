import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

export type PageActivity =
  | { readonly _tag: "Active"; readonly stale: boolean }
  | { readonly _tag: "Paused" };

type Signal =
  | { readonly _tag: "Visibility" }
  | { readonly _tag: "Freeze" }
  | { readonly _tag: "Resume" }
  | { readonly _tag: "PageShow"; readonly persisted: boolean }
  | { readonly _tag: "Online" };

type Phase = PageActivity | { readonly _tag: "Hiding" };

type AccumState = {
  readonly hiddenAt: number | undefined;
  readonly wasPaused: boolean;
  /** The network came back since the page was last active: what was connected may be dead. */
  readonly cameOnline: boolean;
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
          Stream.fromEventListener(window, "online").pipe(Stream.as<Signal>({ _tag: "Online" })),
        ],
        { concurrency: "unbounded" },
      ),
);

/**
 * Tracks whether the page is active or should pause background work: pauses immediately on
 * `freeze` or `pagehide`, and after `hiddenGrace` while hidden. Emits `Active` on return, with
 * `stale: true` when restored from BFCache, hidden longer than `hiddenGrace` (catching
 * OS-frozen timers), or back `online`.
 *
 * Being `offline` pauses nothing: a browser says so by the network interfaces it knows, as in a
 * container, while it reaches the server all the same.
 */
export const pageActivity = (hiddenGrace: Duration.Input): Stream.Stream<PageActivity> =>
  Stream.suspend(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return Stream.empty;
    }
    const grace = Duration.fromInputUnsafe(hiddenGrace);
    const graceMs = Duration.toMillis(grace);
    const initial: Signal =
      document.visibilityState === "hidden" ? { _tag: "Visibility" } : { _tag: "Resume" };

    return Stream.concat(Stream.make(initial), signals).pipe(
      Stream.mapAccumEffect(
        (): AccumState => ({
          hiddenAt: undefined,
          wasPaused: false,
          cameOnline: false,
        }),
        (state, signal) =>
          Effect.map(Clock.currentTimeMillis, (now): AccumStep => {
            const cameOnline = state.cameOnline || signal._tag === "Online";
            if (signal._tag === "Freeze") {
              return [
                { ...state, hiddenAt: state.hiddenAt ?? now, wasPaused: true },
                [{ _tag: "Paused" }],
              ];
            }
            if (document.visibilityState === "hidden") {
              return [
                { ...state, hiddenAt: state.hiddenAt ?? now, cameOnline },
                [state.wasPaused ? { _tag: "Paused" } : { _tag: "Hiding" }],
              ];
            }
            const stale =
              cameOnline ||
              (signal._tag === "PageShow" && signal.persisted) ||
              (state.hiddenAt !== undefined && now - state.hiddenAt >= graceMs);
            return [
              { hiddenAt: undefined, wasPaused: false, cameOnline: false },
              [{ _tag: "Active", stale }],
            ];
          }),
      ),
      Stream.switchMap((phase): Stream.Stream<PageActivity> => {
        switch (phase._tag) {
          case "Active":
          case "Paused":
            return Stream.make(phase);
          case "Hiding":
            return Stream.fromEffect(
              Effect.sleep(grace).pipe(Effect.as<PageActivity>({ _tag: "Paused" })),
            );
        }
      }),
    );
  });
