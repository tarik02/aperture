import type { Session } from "@aperture-browser/session-client";
import { Context, Effect, Stream } from "effect";
import { Mount } from "effect/ui";

export class WorkbenchSession extends Context.Service<WorkbenchSession, Session>()(
  "workbench/Session",
) {}

export const AttachStage = Mount.make("AttachWorkbenchStage", {}, (stage: HTMLDivElement) =>
  Effect.gen(function* () {
    const session = yield* WorkbenchSession;
    const video = stage.querySelector("video");
    const canvas = stage.querySelector("canvas");
    const keys = stage.querySelector("textarea");
    if (video === null || canvas === null || keys === null) {
      return yield* Effect.die("The Effect workbench is missing its session surfaces");
    }
    yield* session.effect.attach({ stage, video, canvas, keys });
    return yield* Effect.never;
  }),
);

export const ObserveKeyboardInset = Mount.makeStream(
  "ObserveWorkbenchKeyboardInset",
  {},
  (workbench: HTMLElement) => {
    const browser = workbench.ownerDocument.defaultView;
    const viewport = browser?.visualViewport;
    if (browser === null || viewport == null) return Stream.empty;

    return Stream.mergeAll({ concurrency: "unbounded" })([
      Stream.make(undefined),
      Stream.fromEventListener(viewport, "resize"),
      Stream.fromEventListener(viewport, "scroll"),
      Stream.fromEventListener(browser, "resize"),
    ]).pipe(
      Stream.map(() =>
        Math.abs(viewport.scale - 1) < 0.01
          ? Math.round(Math.max(0, browser.innerHeight - viewport.height - viewport.offsetTop))
          : 0,
      ),
      Stream.changes,
    );
  },
);
