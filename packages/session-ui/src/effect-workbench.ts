import {
  connect,
  type ConnectOptions,
  type Session,
  type Snapshot,
  type StrokePoint,
  type WorkbenchFeatures,
} from "@aperture-browser/session-client";
import { Cause, Deferred, Effect, Layer, PubSub, Queue, Stream } from "effect";
import { Component } from "effect/ui";
import { BrowserHost } from "effect/ui/html";
import {
  type Action,
  EffectWorkbench,
  Message,
  WorkbenchAction,
  type WorkbenchProps,
} from "./effect-workbench-view.ts";
import {
  persistWorkbenchTheme,
  pointerPreference,
  SaveTheme,
  WorkbenchSession,
} from "./effect-workbench-browser.ts";
import { filesLayer, filesProps } from "./effect-workbench-files.ts";
import { WorkbenchInk } from "./effect-workbench-marks.ts";
import { presenceProps } from "./effect-workbench-presence.ts";
import { recordingsLayer } from "./effect-workbench-recordings.ts";

function workbenchProps(
  session: Session,
  snapshot: Snapshot,
  options: WorkbenchOptions,
  appearance: WorkbenchAppearance,
): WorkbenchProps {
  const { connection, features } = snapshot;
  const visible = appearance.features;
  const open = connection.state === "open" && snapshot.restoring === undefined;
  return {
    theme: appearance.theme,
    hostTheme: options.onThemeChange !== undefined,
    canInspect: open && !snapshot.phone && visible?.devtools !== false && features.devtools.write,
    showTabs: options.onlyTab === undefined && visible?.tabs !== false,
    showNavigation: visible?.navigation !== false,
    showAddress: visible?.addressBar !== false,
    showMenus: visible?.menus !== false,
    showFiles: visible?.files !== false,
    showSlots: options.slots === true,
    showClipboard: visible?.clipboard !== false,
    pointers: pointerPreference.get() !== false,
    showSound: visible?.sound !== false && features.sound.read,
    showRecordings:
      visible?.recordings !== false && (features.recordings.read || features.recordings.write),
    canRename: options.onRename !== undefined,
    sidebar: options.onSidebar !== undefined,
    hostActions: appearance.actions ?? [],
    pace: open && features.recordings.write && visible?.recordings !== false ? snapshot.pace : null,
    phone: snapshot.phone,
    typing: snapshot.typing,
    drawn: snapshot.drawn !== null,
    connection: connection.state,
    reason: connection.state === "closed" ? (connection.reason ?? "") : "",
    restoring: snapshot.restoring !== undefined,
    selected: snapshot.selected ?? null,
    tabs: snapshot.targets
      .filter((tab) => options.onlyTab === undefined || tab.tab === options.onlyTab)
      .map((tab) => ({
        id: tab.tab,
        target: tab.id,
        inspector:
          features.devtools.write && visible?.devtools !== false
            ? session.devtoolsUrl(tab.id)
            : null,
        title: tab.title,
        url: tab.url,
        icon: session.faviconUrl(tab) ?? null,
        preview: session.screenshotUrl(tab.tab, 640),
        cardPicture: session.previewUrl(tab.tab),
        width: tab.width,
        height: tab.height,
        back: tab.goesBack,
        forward: tab.goesForward,
        muted: snapshot.muted.includes(tab.tab),
        sounds: tab.sounds,
        asksForFiles: snapshot.fileRequests.some((file) => file.tab === tab.tab),
        mode: tab.mode,
        mobile: tab.mobile,
      })),
    canNavigate: open && features.tabs.write,
    canGiveInput: open && features.input.write,
    canCopy: open && visible?.clipboard !== false && features.clipboard.read,
    canPaste: open && visible?.clipboard !== false && features.clipboard.write,
    recordings: {
      readable: open && features.recordings.read,
      writable: open && features.recordings.write,
      tab: snapshot.selected ?? null,
    },
    picture: snapshot.picture.way,
    cursor: snapshot.cursor,
    fit: snapshot.fit,
    presence: presenceProps(snapshot, visible?.presence !== false),
    files: filesProps(session, snapshot),
    pageMenu:
      snapshot.menu === undefined || visible?.pageMenu === false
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
  reconnect: Effect.Effect<void>,
  rename: Effect.Effect<void>,
  options: WorkbenchOptions,
  appearance: WorkbenchAppearance,
  ink: PubSub.PubSub<StrokePoint>,
): Effect.Effect<typeof Message.Type> {
  const live = session.effect;
  switch (action._tag) {
    case "SelectedTab":
      return done(live.select(action.tab));
    case "ClosedTab":
      return done(live.closeTab(action.tab));
    case "ClosedTabs":
      return done(Effect.forEach(action.tabs, (tab) => live.closeTab(tab), { discard: true }));
    case "MovedTab":
      return done(live.moveTab(action.tab, action.before ?? undefined));
    case "DuplicatedTab":
      return done(live.go({ url: action.url }, { newTab: true, after: action.tab }));
    case "CopiedUrl":
      return live
        .copyHere([{ type: "text/plain", data: new TextEncoder().encode(action.url) }])
        .pipe(
          Effect.map((copied) =>
            report(copied ? "URL copied" : "This browser did not take the copy"),
          ),
        );
    case "SelectedAll":
      return done(live.selectAll);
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
    case "ClearedPointer":
      return live.point().pipe(Effect.as(Message.Quiet()));
    case "Pointed":
    case "Drew": {
      return Effect.gen(function* () {
        const snapshot = session.getSnapshot();
        const tab = snapshot.targets.find((one) => one.tab === snapshot.selected);
        const area = container.querySelector("[data-member-marks]")?.getBoundingClientRect();
        if (tab?.tab !== action.tab || area === undefined || area.width === 0 || area.height === 0)
          return Message.Quiet();
        const x = Math.max(
          0,
          Math.min(tab.width, ((action.x - area.left) / area.width) * tab.width),
        );
        const y = Math.max(
          0,
          Math.min(tab.height, ((action.y - area.top) / area.height) * tab.height),
        );
        if (action._tag === "Pointed") {
          yield* live.point({ x, y });
        } else {
          yield* live.draw(action.stroke, action.phase, { x, y });
          if (snapshot.presence !== undefined) {
            yield* PubSub.publish(ink, {
              x,
              y,
              member: snapshot.presence.you,
              stroke: action.stroke,
              phase: action.phase,
            });
          }
          if (action.phase === "move") yield* live.point({ x, y });
        }
        return Message.Quiet();
      });
    }
    case "ChangedLease":
      return done(live.lease(action.way));
    case "Followed":
      return done(
        options.onlyTab === undefined ? live.follow(action.member ?? undefined) : Effect.void,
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
      return done(reconnect);
    case "OpenedNameEditor":
      return done(rename);
    case "OpenedSidebar":
      return done(Effect.sync(() => options.onSidebar?.()));
    case "SelectedHostAction":
      return done(
        Effect.sync(() => {
          if (appearance.actions?.some((one) => one.id === action.id && !one.disabled)) {
            options.onAction?.(action.id);
          }
        }),
      );
    case "ChangedPace":
      return live.pace.set(action.pace).pipe(
        Effect.match({
          onSuccess: () => report(""),
          onFailure: (error) => report(error.message),
        }),
      );
  }
}

export interface WorkbenchAppearance {
  readonly theme: WorkbenchProps["theme"];
  readonly features?: WorkbenchFeatures | undefined;
  readonly actions?: WorkbenchProps["hostActions"] | undefined;
}

export interface WorkbenchOptions extends WorkbenchAppearance {
  readonly fit: boolean;
  readonly slots?: boolean | undefined;
  readonly appearanceChanges?: Stream.Stream<WorkbenchAppearance> | undefined;
  readonly onlyTab?: number | undefined;
  readonly onSession?: ((session: Session | null) => void) | undefined;
  readonly onRename?: (() => void) | undefined;
  readonly onThemeChange?: ((theme: WorkbenchAppearance["theme"]) => void) | undefined;
  readonly onDrawn?: (() => void) | undefined;
  readonly onSidebar?: (() => void) | undefined;
  readonly onAction?: ((id: string) => void) | undefined;
}

export function runWorkbench(
  container: HTMLElement,
  connection: ConnectOptions,
  options: WorkbenchOptions,
) {
  let firstTab = connection.tab;
  const run = Effect.scoped(
    Effect.gen(function* () {
      const session = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const client = connect({ ...connection, tab: firstTab });
          options.onSession?.(client);
          return client;
        }),
        (client) =>
          Effect.sync(() => {
            client.close();
            options.onSession?.(null);
          }),
      );
      const reconnect = yield* Deferred.make<void>();
      const ink = yield* Effect.acquireRelease(PubSub.unbounded<StrokePoint>(), PubSub.shutdown);
      let appearance: WorkbenchAppearance = options;
      const component = EffectWorkbench.pipe(
        Component.provide(
          SaveTheme.toLayer(({ theme }) =>
            options.onThemeChange === undefined
              ? persistWorkbenchTheme(theme)
              : Effect.sync(() => options.onThemeChange?.(theme)).pipe(Effect.as(Component.noop)),
          ),
        ),
        Component.provide(
          WorkbenchAction.toLayer(({ action }) =>
            perform(
              session,
              container,
              action,
              Deferred.succeed(reconnect, undefined).pipe(Effect.asVoid),
              Effect.sync(() => options.onRename?.()),
              options,
              appearance,
              ink,
            ),
          ),
        ),
        Component.provide(filesLayer(session)),
        Component.provide(recordingsLayer(session)),
        Component.provide(Layer.succeed(WorkbenchInk, ink)),
        Component.provide(Layer.succeed(WorkbenchSession, session)),
      );
      const root = yield* BrowserHost.mountEffect(
        component,
        workbenchProps(session, session.getSnapshot(), options, appearance),
        container,
        { head: false },
      );
      yield* root.adopted;
      let fit = options.fit;
      let drawn = false;
      const snapshots = Stream.runForEach(session.effect.changes, (snapshot) =>
        Effect.gen(function* () {
          root.setProps(workbenchProps(session, snapshot, options, appearance));
          if (snapshot.selected !== undefined) firstTab = undefined;
          if (!drawn && (snapshot.drawn !== null || snapshot.connection.state === "closed")) {
            drawn = true;
            options.onDrawn?.();
          }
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
      const pointers = Stream.runForEach(session.effect.pointers, ({ member, at }) =>
        Effect.sync(() => {
          const tab = session.getSnapshot().selected;
          if (tab !== undefined) root.send(Message.RemotePointed({ member, at: at ?? null, tab }));
        }),
      );
      const pointerVisibility = Stream.callback<void>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            pointerPreference.subscribe(() => {
              Queue.offerUnsafe(queue, undefined);
            }),
          ),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
      ).pipe(
        Stream.runForEach(() =>
          Effect.sync(() =>
            root.setProps(workbenchProps(session, session.getSnapshot(), options, appearance)),
          ),
        ),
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
      const appearances = Stream.runForEach(options.appearanceChanges ?? Stream.empty, (next) =>
        Effect.sync(() => {
          appearance = next;
          root.setProps(workbenchProps(session, session.getSnapshot(), options, appearance));
        }),
      );
      yield* Effect.raceFirst(
        Effect.all([snapshots, failures, phoneBar, appearances, pointers, pointerVisibility], {
          concurrency: "unbounded",
        }),
        Deferred.await(reconnect),
      );
    }),
  ).pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logError("Effect workbench failed", cause),
    ),
  );
  return Effect.forever(run);
}
