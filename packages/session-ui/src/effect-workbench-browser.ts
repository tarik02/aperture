import type { Session } from "@aperture-browser/session-client";
import { createStoredJson } from "@aperture-browser/ui/storage";
import { Context, Effect, Schema, Stream } from "effect";
import { Command, Component, Mount } from "effect/ui";

export const pointerPreference = createStoredJson<boolean>("aperture.session.pointers");
export const StorePointers = Command.make(
  "StoreWorkbenchPointers",
  { args: { show: Schema.Boolean } },
  ({ show }) => Effect.sync(() => pointerPreference.set(show)).pipe(Effect.as(Component.noop)),
);

const THEME_KEY = "aperture.workbench.theme";

export const WorkbenchTheme = Schema.Literals(["system", "light", "dark"]);
const isTheme = Schema.is(WorkbenchTheme);

export function readWorkbenchTheme(requested: string | null): typeof WorkbenchTheme.Type {
  if (isTheme(requested)) return requested;
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return isTheme(saved) ? saved : "system";
  } catch {
    return "system";
  }
}

export class SaveTheme extends Command.Service<SaveTheme>()("workbench/SaveTheme", {
  args: { theme: WorkbenchTheme },
}) {}

export const persistWorkbenchTheme = (theme: typeof WorkbenchTheme.Type) =>
  Effect.try(() => window.localStorage.setItem(THEME_KEY, theme)).pipe(
    Effect.ignore,
    Effect.as(Component.noop),
  );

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
