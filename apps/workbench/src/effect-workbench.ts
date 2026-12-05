import {
  connect,
  type ConnectOptions,
  type Session,
  type Snapshot,
} from "@aperture-browser/session-client";
import { Cause, Effect, Layer, Stream } from "effect";
import { Component } from "effect/ui";
import { BrowserHost } from "effect/ui/html";
import {
  type Action,
  EffectWorkbench,
  Message,
  WorkbenchAction,
  type WorkbenchProps,
} from "./effect-workbench-view.ts";
import { WorkbenchSession } from "./effect-workbench-browser.ts";
import { filesLayer, filesProps } from "./effect-workbench-files.ts";
import "./effect-workbench.css";

function workbenchProps(
  session: Session,
  snapshot: Snapshot,
  theme: WorkbenchProps["theme"],
): WorkbenchProps {
  const { connection, features } = snapshot;
  const open = connection.state === "open" && snapshot.restoring === undefined;
  return {
    theme,
    phone: snapshot.phone,
    typing: snapshot.typing,
    connection: connection.state,
    reason: connection.state === "closed" ? (connection.reason ?? "") : "",
    restoring: snapshot.restoring !== undefined,
    selected: snapshot.selected ?? null,
    tabs: snapshot.targets.map((tab) => ({
      id: tab.tab,
      title: tab.title,
      url: tab.url,
      icon: session.faviconUrl(tab) ?? null,
      width: tab.width,
      height: tab.height,
      back: tab.goesBack,
      forward: tab.goesForward,
      muted: snapshot.muted.includes(tab.tab),
    })),
    canNavigate: open && features.tabs.write,
    canGiveInput: open && features.input.write,
    canCopy: open && features.clipboard.read,
    canPaste: open && features.clipboard.write,
    canRecord: open && features.recordings.write,
    picture: snapshot.picture.way,
    cursor: snapshot.cursor,
    fit: snapshot.fit,
    members: snapshot.presence?.members.map(({ name }) => name) ?? [],
    files: filesProps(session, snapshot),
    pageMenu:
      snapshot.menu === undefined
        ? null
        : {
            x: snapshot.menu.x,
            y: snapshot.menu.y,
            link: snapshot.menu.link ?? null,
            image: snapshot.menu.image ?? null,
            editable: snapshot.menu.editable,
          },
  };
}

const report = (note: string) => Message.Reported({ note });
const done = (effect: Effect.Effect<void>) => effect.pipe(Effect.as(report("")));

function perform(
  session: Session,
  container: HTMLElement,
  action: typeof Action.Type,
): Effect.Effect<typeof Message.Type> {
  const live = session.effect;
  switch (action._tag) {
    case "SelectedTab":
      return done(live.select(action.tab));
    case "ClosedTab":
      return done(live.closeTab(action.tab));
    case "OpenedTab":
      return done(live.newTab);
    case "WentToAddress":
      return Effect.suspend(() => {
        const { selected, connection, features } = session.getSnapshot();
        return selected === action.tab && connection.state === "open" && features.tabs.write
          ? done(live.go({ url: action.url }).pipe(Effect.andThen(live.focus)))
          : Effect.succeed(report("The selected tab changed"));
      });
    case "WentAlong":
      return done(live.dismissMenu.pipe(Effect.andThen(live.go({ along: action.along }))));
    case "ChangedPicture":
      return done(live.setPicture({ way: action.way }));
    case "ChangedPageMode":
      return done(live.setMode(action.mode));
    case "FittedPicture":
      return done(live.setViewport("fit", { whenFree: true }));
    case "MutedTab":
      return done(live.setMuted(action.tab, action.muted));
    case "Copied":
      return done(live.dismissMenu.pipe(Effect.andThen(live.copySelection)));
    case "Pasted":
      return live.dismissMenu.pipe(Effect.andThen(live.paste())).pipe(
        Effect.tap((pasted) => (pasted ? live.focus : Effect.void)),
        Effect.map((pasted) => report(pasted ? "" : "Clipboard text is unavailable")),
      );
    case "TookControl":
      return done(live.lease("take"));
    case "TookScreenshot":
      return live.screenshots.take(session.getSnapshot().selected).pipe(
        Effect.match({
          onSuccess: () => report("Screenshot saved in the session"),
          onFailure: (error) => report(error.message),
        }),
      );
    case "StartedRecording": {
      const tab = session.getSnapshot().selected;
      return tab === undefined
        ? Effect.succeed(report("Select a tab to record"))
        : live.recordings.start({ tab }).pipe(
            Effect.match({
              onSuccess: ({ id }) => Message.StartedRecording({ id }),
              onFailure: (error) => report(error.message),
            }),
          );
    }
    case "StoppedRecording":
      return live.recordings.stop(action.id).pipe(
        Effect.match({
          onSuccess: () => Message.StoppedRecording(),
          onFailure: (error) => report(error.message),
        }),
      );
    case "OpenedLink":
      return done(
        live.dismissMenu.pipe(Effect.andThen(live.go({ url: action.url }, { newTab: true }))),
      );
    case "CopiedImage":
      return done(live.dismissMenu.pipe(Effect.andThen(live.copyPicture(action.url))));
    case "DismissedMenu":
      return done(live.dismissMenu);
    case "OpenedKeyboard":
      return done(
        Effect.sync(() => {
          const keys = container.querySelector("textarea[data-aperture-surface=keys]");
          if (
            keys instanceof HTMLTextAreaElement &&
            keys === container.ownerDocument.activeElement
          ) {
            keys.blur();
          }
        }).pipe(Effect.andThen(live.focus)),
      );
    case "Reconnected":
      return done(Effect.sync(() => location.reload()));
  }
}

export function mountEffectWorkbench(
  container: HTMLElement,
  connection: ConnectOptions,
  options: { readonly fit: boolean; readonly theme: "light" | "dark" | "system" },
) {
  const viewportMeta = container.ownerDocument.querySelector('meta[name="viewport"]');
  if (viewportMeta instanceof HTMLMetaElement) {
    // When the keyboard opens, the chrome follows the visible window and the stage keeps its size.
    viewportMeta.content = viewportMeta.content.replace(
      "interactive-widget=resizes-content",
      "interactive-widget=resizes-visual",
    );
  }
  const run = Effect.scoped(
    Effect.gen(function* () {
      const session = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const client = connect(connection);
          window.apertureSession = client;
          return client;
        }),
        (client) =>
          Effect.sync(() => {
            client.close();
            window.apertureSession = undefined;
          }),
      );
      const component = EffectWorkbench.pipe(
        Component.provide(
          WorkbenchAction.toLayer(({ action }) => perform(session, container, action)),
        ),
        Component.provide(filesLayer(session)),
        Component.provide(Layer.succeed(WorkbenchSession, session)),
      );
      const root = yield* BrowserHost.mountEffect(
        component,
        workbenchProps(session, session.getSnapshot(), options.theme),
        container,
        { head: false },
      );
      yield* root.adopted;
      let fit = options.fit;
      const snapshots = Stream.runForEach(session.effect.changes, (snapshot) =>
        Effect.gen(function* () {
          root.setProps(workbenchProps(session, snapshot, options.theme));
          if (
            fit &&
            snapshot.connection.state === "open" &&
            snapshot.selected !== undefined &&
            snapshot.features.tabs.write
          ) {
            fit = false;
            yield* session.effect.setViewport("fit", { whenFree: true });
          }
        }),
      );
      const failures = Stream.runForEach(session.effect.failures, ({ reason }) =>
        Effect.sync(() => root.send(report(reason))),
      );
      let dragged = 0;
      let lastDrag = 0;
      const phoneBar = Stream.runForEach(session.effect.dragged, ({ x, y }) =>
        Effect.sync(() => {
          if (!session.getSnapshot().phone || Math.abs(y) <= Math.abs(x)) return;
          const now = performance.now();
          if (now - lastDrag > 400 || Math.sign(y) !== Math.sign(dragged)) dragged = 0;
          lastDrag = now;
          dragged += y;
          if (dragged > 48 || dragged < -24) {
            root.send(dragged > 0 ? Message.HidPhoneBar() : Message.ShowedPhoneBar());
            dragged = 0;
          }
        }),
      );
      yield* Effect.all([snapshots, failures, phoneBar], { concurrency: "unbounded" });
    }),
  ).pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logError("Effect workbench failed", cause),
    ),
  );
  const leave = Stream.fromEventListener<PageTransitionEvent>(window, "pagehide").pipe(
    Stream.filter((event) => !event.persisted),
    Stream.runHead,
  );
  Effect.runFork(Effect.raceFirst(run, leave));
}
