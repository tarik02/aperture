import { SessionError, type EditRecording, type Session } from "@aperture-browser/session-client";
import {
  buttonVariants,
  inputClassName,
  popoverContentClassName,
} from "@aperture-browser/ui/control-styles";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Popover } from "effect/ui/kit";
import { uiIcon } from "@aperture-browser/ui/icons";
import { RecordingPlayer, recordingTrackLayer } from "./recording-player.ts";

const Capture = Schema.Literals(["continuous", "bursts"]);
const Idle = Schema.Literals(["keep", "speed", "cut"]);
const Rate = Schema.Literals([30, 60]);
const Settings = Schema.Struct({
  capture: Capture,
  idle: Idle,
  ripple: Schema.Boolean,
  fps: Rate,
  follow: Schema.Boolean,
});
type Settings = typeof Settings.Type;

const DEFAULTS: Settings = {
  capture: "continuous",
  idle: "keep",
  ripple: false,
  fps: 60,
  follow: false,
};

const options = (settings: Settings): EditRecording => ({
  capture: settings.capture,
  idle: settings.capture === "bursts" || settings.idle === "keep" ? null : settings.idle,
  ripple: settings.ripple,
  fps: settings.fps,
});

const State = Schema.Literals(["Recording", "Editing", "Finished", "Failed"]);
const Asset = Schema.TaggedUnion({
  Recording: {
    id: Schema.String,
    tab: Schema.Number,
    title: Schema.String,
    time: Schema.Number,
    state: State,
    failure: Schema.NullOr(Schema.String),
    file: Schema.String,
    preview: Schema.NullOr(Schema.String),
    timeline: Schema.NullOr(Schema.String),
    settings: Settings,
  },
  Screenshot: {
    id: Schema.String,
    title: Schema.String,
    time: Schema.Number,
    file: Schema.String,
    preview: Schema.String,
    width: Schema.Number,
    height: Schema.Number,
  },
});
type Asset = typeof Asset.Type;

export const RecordingsProps = Schema.Struct({
  readable: Schema.Boolean,
  openedByHost: Schema.optional(Schema.Boolean),
  hideTrigger: Schema.optional(Schema.Boolean),
  writable: Schema.Boolean,
  tab: Schema.NullOr(Schema.Number),
});

class Kept extends Query.Service<Kept>()("workbench/Kept", {
  args: { enabled: Schema.Boolean },
  success: Schema.Array(Asset),
  error: SessionError,
  staleTime: 0,
  refetchInterval: (result, { enabled }) => {
    if (!enabled) return undefined;
    if (result._tag === "Failure") return "5 seconds";
    return result.value.some(
      (asset) =>
        asset._tag === "Recording" && (asset.state === "Recording" || asset.state === "Editing"),
    )
      ? "2 seconds"
      : "15 seconds";
  },
}) {}

const Operation = UiSchema.TaggedEnum({
  Start: { tab: Schema.Number, follow: Schema.Boolean },
  Screenshot: { tab: Schema.Number },
  Stop: { id: Schema.String, settings: Settings },
  Edit: { id: Schema.String, settings: Settings },
});

const Message = UiSchema.TaggedEnum({
  OpenedMenu: {},
  FocusedItem: { index: Schema.Number },
  MoveItem: { by: Schema.Number, last: Schema.Number },
  OpenedSettings: {},
  ClosedSettings: {},
  Playing: { playing: Schema.Boolean },
  WokeBars: {},
  HidBars: {},
  HoveredBar: { hovering: Schema.Boolean },
  ClosedMenu: {},
  Asked: { operation: Operation },
  Finished: { note: Schema.String, failed: Schema.Boolean },
  Viewed: { key: Schema.String },
  Closed: {},
  ToggledList: {},
  BeganEdit: { settings: Settings },
  CancelledEdit: {},
  ChangedCapture: { value: Capture },
  ChangedIdle: { value: Idle },
  ChangedRate: { value: Rate },
  ToggledRipple: {},
  ToggledFollow: {},
});

class Save extends Command.Service<Save>()("workbench/SaveRecording", {
  args: { operation: Operation },
  success: Message,
  invalidates: () => [Kept],
}) {}

const IdleBars = Command.make("IdleRecordingBars", { mode: "switch" }, () =>
  Effect.sleep("2500 millis").pipe(Effect.as(Message.HidBars())),
);
const RecordingTrigger = Html.ref("RecordingTrigger", "button");
const Events = UiSchema.TaggedEnum({ Closed: {} });
const recordingItem = (index: number) => Html.ref(`RecordingAction${index}`, "button");

const keyOf = (asset: Asset) => `${asset._tag}:${asset.id}`;
const titleOf = (asset: Asset) =>
  asset.title || (asset._tag === "Recording" ? "Recording" : "Screenshot");

export const WorkbenchRecordings = Html.component({
  name: "WorkbenchRecordings",
  props: RecordingsProps,
  model: Schema.Struct({
    open: Schema.Boolean,
    configuring: Schema.Boolean,
    focused: Schema.Number,
    playing: Schema.Boolean,
    awake: Schema.Boolean,
    overBar: Schema.Boolean,
    viewing: Schema.NullOr(Schema.String),
    settings: Settings,
    editing: Schema.NullOr(Settings),
    listed: Schema.Boolean,
    busy: Schema.Boolean,
    note: Schema.String,
    failed: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  queries: {
    kept: { query: Kept, args: ({ props }) => ({ enabled: props.readable }) },
  },
  children: ($) => {
    const listed = Option.getOrElse(AsyncResult.value($.queries.kept), () => []);
    const viewed = listed.find((one) => keyOf(one) === $.model.viewing);
    return {
      player:
        viewed?._tag === "Recording"
          ? Component.child(RecordingPlayer, {
              props: {
                file: viewed.file,
                preview: viewed.preview,
                timeline: viewed.timeline,
                controlsShown:
                  $.model.awake ||
                  $.model.overBar ||
                  $.model.listed ||
                  $.model.editing !== null ||
                  !$.model.playing,
              },
              onEmit: { Playback: ({ playing }) => Message.Playing({ playing }) },
            })
          : undefined,
    };
  },
}).make({
  init: () => ({
    open: false,
    configuring: false,
    focused: 0,
    playing: false,
    awake: true,
    overBar: false,
    viewing: null,
    settings: DEFAULTS,
    editing: null,
    listed: false,
    busy: false,
    note: "",
    failed: false,
  }),
  subscriptions: ({ model }) => [
    model.viewing !== null &&
      HtmlSubscription.onDocument(
        "keydown",
        ({ key }) =>
          key === "Escape"
            ? model.editing !== null
              ? Message.CancelledEdit()
              : model.listed
                ? Message.ToggledList()
                : Message.Closed()
            : undefined,
        { capture: true, preventDefault: true },
      ),
  ],
  update: {
    Playing: ($, { playing }) =>
      $.evolve({ playing, awake: true }).run(
        playing ? IdleBars.make() : Command.interrupt(IdleBars),
      ),
    WokeBars: ($) => $.evolve({ awake: true }).run(IdleBars.make()),
    HidBars: ($) => $.evolve({ awake: false }),
    HoveredBar: ($, { hovering }) =>
      $.evolve({ overBar: hovering, awake: true }).run(IdleBars.make()),
    OpenedMenu: ($) => $.evolve({ open: true, focused: 0 }),
    FocusedItem: ($, { index }) => $.evolve({ focused: index }),
    MoveItem: ($, { by, last }) => {
      const index = Math.max(0, Math.min(last, $.model.focused + by));
      return $.evolve({ focused: index }).run(
        HtmlCommand.focus(recordingItem(index), () => Component.noop),
      );
    },
    OpenedSettings: ($) => $.evolve({ open: false, configuring: true }).emit(Events.Closed()),
    ClosedSettings: ($) =>
      $.evolve({ configuring: false }).run(
        HtmlCommand.focus(RecordingTrigger, () => Component.noop),
      ),
    ClosedMenu: ($) => $.evolve({ open: false }).emit(Events.Closed()),
    Asked: ($, { operation }) =>
      $.props.writable && !$.model.busy
        ? $.evolve({ open: false, busy: true, note: "", failed: false }).run(
            Save.make({ operation }),
          )
        : $.model,
    Finished: ($, { note, failed }) =>
      $.evolve({ busy: false, note, failed, editing: failed ? $.model.editing : null }),
    Viewed: ($, { key }) =>
      $.evolve({
        viewing: key,
        editing: null,
        listed: false,
        open: false,
        awake: true,
        playing: false,
        overBar: false,
      }).emit(Events.Closed()),
    Closed: ($) =>
      $.evolve({
        viewing: null,
        listed: false,
        editing: null,
        playing: false,
        awake: true,
        overBar: false,
      }).run(HtmlCommand.focus(RecordingTrigger, () => Component.noop)),
    ToggledList: ($) => $.evolve({ listed: !$.model.listed }),
    BeganEdit: ($, { settings }) => $.evolve({ editing: settings }),
    CancelledEdit: ($) => $.evolve({ editing: null }),
    ChangedCapture: ($, { value }) =>
      $.model.editing === null
        ? $.evolve({ settings: { ...$.model.settings, capture: value } })
        : $.evolve({ editing: { ...$.model.editing, capture: value } }),
    ChangedIdle: ($, { value }) =>
      $.model.editing === null
        ? $.evolve({ settings: { ...$.model.settings, idle: value } })
        : $.evolve({ editing: { ...$.model.editing, idle: value } }),
    ChangedRate: ($, { value }) =>
      $.model.editing === null
        ? $.evolve({ settings: { ...$.model.settings, fps: value } })
        : $.evolve({ editing: { ...$.model.editing, fps: value } }),
    ToggledRipple: ($) =>
      $.model.editing === null
        ? $.evolve({ settings: { ...$.model.settings, ripple: !$.model.settings.ripple } })
        : $.evolve({ editing: { ...$.model.editing, ripple: !$.model.editing.ripple } }),
    ToggledFollow: ($) =>
      $.evolve({ settings: { ...$.model.settings, follow: !$.model.settings.follow } }),
  },
  view: (h, model) => {
    const { tab, writable } = h.props;
    const open = model.open || h.props.openedByHost === true;
    const kept: readonly Asset[] = Option.getOrElse(AsyncResult.value(h.queries.kept), () => []);
    const running = kept.filter(
      (one): one is typeof Asset.cases.Recording.Type =>
        one._tag === "Recording" && one.state === "Recording",
    );
    const saved = kept.filter((one) => one._tag !== "Recording" || one.state !== "Recording");
    const viewed = saved.find((one) => keyOf(one) === model.viewing);
    const button = (label: string, message: typeof Message.Type, disabled = false) =>
      h.button
        .attr("type", "button")
        .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
        .disabled(disabled)
        .on("click", message)
        .children(label);
    const assetButton = (asset: Asset) =>
      h.button
        .key(keyOf(asset))
        .attr("type", "button")
        .attr("class", `effect-recording-item ${buttonVariants({ variant: "ghost", size: "sm" })}`)
        .attr("data-kept", asset._tag === "Recording" ? "recording" : "screenshot")
        .attr("data-kept-id", asset.id)
        .on("click", Message.Viewed({ key: keyOf(asset) }))
        .children(
          asset.preview === null ? null : h.img.attr("src", asset.preview).attr("alt", ""),
          h.span(titleOf(asset)),
          asset._tag === "Recording"
            ? h.small.attr("data-recording-state", asset.state).children(asset.state)
            : h.small("Screenshot"),
        );
    const controls = (settings: Settings, includesFollow: boolean) =>
      h.fieldset
        .attr("class", "effect-recording-fields")
        .disabled(model.busy || !writable)
        .children(
          h.label.children(
            "Capture",
            h.select
              .attr("class", inputClassName)
              .value(settings.capture)
              .on("change", ({ value }) =>
                Schema.is(Capture)(value) ? Message.ChangedCapture({ value }) : undefined,
              )
              .children(
                h.option.attr("value", "continuous").children("Continuous"),
                h.option.attr("value", "bursts").children("Bursts"),
              ),
          ),
          h.label.children(
            "Quiet stretches",
            h.select
              .attr("class", inputClassName)
              .value(settings.idle)
              .disabled(settings.capture === "bursts")
              .on("change", ({ value }) =>
                Schema.is(Idle)(value) ? Message.ChangedIdle({ value }) : undefined,
              )
              .children(
                h.option.attr("value", "keep").children("Keep"),
                h.option.attr("value", "speed").children("Speed up"),
                h.option.attr("value", "cut").children("Cut"),
              ),
          ),
          h.label.children(
            "Frames per second",
            h.select
              .attr("class", inputClassName)
              .value(String(settings.fps))
              .on("change", ({ value }) => Message.ChangedRate({ value: value === "30" ? 30 : 60 }))
              .children(
                h.option.attr("value", "30").children("30"),
                h.option.attr("value", "60").children("60"),
              ),
          ),
          h.label.children(
            h.input
              .attr("type", "checkbox")
              .checked(settings.ripple)
              .on("change", Message.ToggledRipple()),
            "Highlight clicks",
          ),
          includesFollow
            ? h.label.children(
                h.input
                  .attr("type", "checkbox")
                  .checked(settings.follow)
                  .on("change", Message.ToggledFollow()),
                "Follow automation",
              )
            : null,
        );
    const editSetting = (
      label: string,
      value: string,
      items: ReadonlyArray<{ label: string; picked: typeof Message.Type }>,
    ) =>
      h.details.attr("class", "effect-recording-edit-setting").children(
        h.summary.attr("role", "menuitem").children(label, h.small(value)),
        items.map((item) => button(item.label, item.picked, model.busy).attr("role", "menuitem")),
      );
    const editControls = (settings: Settings) =>
      h.div.children(
        editSetting("Capture", settings.capture === "bursts" ? "Bursts" : "Continuous", [
          { label: "Continuous", picked: Message.ChangedCapture({ value: "continuous" }) },
          { label: "Bursts", picked: Message.ChangedCapture({ value: "bursts" }) },
        ]),
        settings.capture === "bursts"
          ? null
          : editSetting(
              "Quiet stretches",
              settings.idle === "speed" ? "Speed up" : settings.idle === "cut" ? "Cut" : "Keep",
              [
                { label: "Keep", picked: Message.ChangedIdle({ value: "keep" }) },
                { label: "Speed up", picked: Message.ChangedIdle({ value: "speed" }) },
                { label: "Cut", picked: Message.ChangedIdle({ value: "cut" }) },
              ],
            ),
        editSetting("Frames per second", String(settings.fps), [
          { label: "30", picked: Message.ChangedRate({ value: 30 }) },
          { label: "60", picked: Message.ChangedRate({ value: 60 }) },
        ]),
        button("Highlight clicks", Message.ToggledRipple(), model.busy)
          .attr("role", "menuitemcheckbox")
          .attr("aria-checked", settings.ripple ? "true" : "false"),
      );
    const items: Array<{
      readonly value: string;
      readonly label: string;
      readonly disabled: boolean;
      readonly asset?: Asset;
      readonly picked?: typeof Message.Type | undefined;
    }> = [
      {
        value: "screenshot",
        label: "Screenshot",
        disabled: !writable || model.busy || tab === null,
        picked:
          tab === null ? undefined : Message.Asked({ operation: Operation.Screenshot({ tab }) }),
      },
      {
        value: "start",
        label: "Record this tab",
        disabled: !writable || model.busy || tab === null || running.some((one) => one.tab === tab),
        picked:
          tab === null
            ? undefined
            : Message.Asked({ operation: Operation.Start({ tab, follow: model.settings.follow }) }),
      },
      ...running.map((one) => ({
        value: `stop:${one.id}`,
        label: "Stop recording",
        disabled: !writable || model.busy,
        picked: Message.Asked({
          operation: Operation.Stop({ id: one.id, settings: model.settings }),
        }),
      })),
      ...(writable
        ? [
            {
              value: "settings",
              label: "Recording settings",
              disabled: model.busy,
              picked: Message.OpenedSettings(),
            },
          ]
        : []),
      ...saved.slice(0, 6).map((asset) => ({
        value: `view:${keyOf(asset)}`,
        label: titleOf(asset),
        asset,
        disabled: false,
        picked: Message.Viewed({ key: keyOf(asset) }),
      })),
    ];
    const edit = model.editing;
    const barsShown =
      model.awake || model.overBar || model.listed || edit !== null || !model.playing;
    const status = () =>
      model.note === ""
        ? null
        : h.p.attr("role", model.failed ? "alert" : "status").children(model.note);

    return h.div.attr("class", "effect-options").children(
      Popover(h, {
        props: {
          open,
          anchor: h.props.hideTrigger ? "workbench-phone-options-trigger" : undefined,
          align: "end",
          sideOffset: 6,
          positionMethod: "fixed",
          modal: true,
          finalFocus: false,
        },
        onEmit: {
          RequestedOpen: () => Message.OpenedMenu(),
          RequestedClose: () => Message.ClosedMenu(),
          Settled: () => undefined,
        },
        view: (menu) =>
          h.div(
            menu
              .trigger({
                element: h.button
                  .ref(RecordingTrigger)
                  .attr("type", "button")
                  .attr(
                    "class",
                    buttonVariants({
                      variant: running.length === 0 ? "ghost" : "destructive",
                      size: "icon-sm",
                    }),
                  )
                  .attr("aria-label", running.length === 0 ? "Recording" : "Recording in progress")
                  .attr("title", running.length === 0 ? "Recording" : "Recording in progress")
                  .attr("data-workbench-recording", "")
                  .attr("hidden", h.props.hideTrigger ? "" : undefined),
              })
              .children(uiIcon("record", 16, running.length > 0)),
            menu.portal(h.div)?.children(
              menu.positioner(h.div).children(
                menu
                  .popup(
                    h.div
                      .attr("class", `effect-recordings ${popoverContentClassName}`)
                      .attr("data-slot", "dropdown-menu-content"),
                  )
                  .children(
                    h.div
                      .attr("role", "menu")
                      .attr("aria-label", "Recording actions")
                      .on(
                        "keydown",
                        ({ key }) => {
                          const last = items.length - 1;
                          if (key === "ArrowDown" || key === "ArrowUp") {
                            return Message.MoveItem({ by: key === "ArrowDown" ? 1 : -1, last });
                          }
                          if (key === "Home" || key === "End")
                            return Message.MoveItem({ by: key === "Home" ? -last : last, last });
                          return undefined;
                        },
                        { preventDefault: true },
                      )
                      .children(
                        items.map(({ value, label, asset, disabled, picked }, index) =>
                          h.button
                            .key(value)
                            .ref(recordingItem(index))
                            .attr("type", "button")
                            .attr("role", open ? "menuitem" : undefined)
                            .attr("aria-disabled", disabled ? "true" : undefined)
                            .attr("class", "effect-picture-item effect-recording-item")
                            .attr(
                              "data-kept",
                              asset === undefined
                                ? undefined
                                : asset._tag === "Recording"
                                  ? "recording"
                                  : "screenshot",
                            )
                            .attr("data-kept-id", asset?.id)
                            .on("focus", Message.FocusedItem({ index }))
                            .on("click", () => (disabled ? undefined : picked))
                            .children(
                              asset?.preview == null
                                ? null
                                : h.img.attr("src", asset.preview).attr("alt", ""),
                              h.span(label),
                              asset?._tag === "Recording"
                                ? h.small
                                    .attr("data-recording-state", asset.state)
                                    .children(asset.state)
                                : null,
                            ),
                        ),
                      ),
                    status(),
                  ),
              ),
            ),
          ),
      }),
      model.failed && viewed === undefined
        ? h.p.attr("class", "effect-recording-failure").attr("role", "alert").children(model.note)
        : null,
      model.configuring
        ? h.dialog
            .modal(true)
            .on("cancel", Message.ClosedSettings(), { preventDefault: true })
            .on("close", Message.ClosedSettings())
            .attr("class", "effect-recording-gallery")
            .attr("aria-label", "Recording settings")
            .children(
              h.h2("Recording settings"),
              controls(model.settings, true),
              button("Done", Message.ClosedSettings()),
            )
        : null,
      viewed === undefined
        ? null
        : h.dialog
            .modal(true)
            .on("cancel", Message.Closed(), { preventDefault: true })
            .on("close", Message.Closed())
            .attr("class", "effect-recording-gallery effect-recording-preview")
            .attr("data-kept-gallery", "")
            .on("pointermove", Message.WokeBars())
            .attr("aria-label", titleOf(viewed))
            .children(
              h.header
                .attr("data-kept-bars", barsShown ? "shown" : "hidden")
                .on("pointerenter", Message.HoveredBar({ hovering: true }))
                .on("pointerleave", Message.HoveredBar({ hovering: false }))
                .children(
                  h.h2(titleOf(viewed)),
                  button("Library", Message.ToggledList()).attr("data-kept-list-button", ""),
                  h.a
                    .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                    .attr("href", viewed.file)
                    .attr("aria-label", "Download")
                    .attr("download", "")
                    .children("Download"),
                  viewed._tag === "Recording" && viewed.state === "Finished" && writable
                    ? button("Edit again", Message.BeganEdit({ settings: viewed.settings })).attr(
                        "data-kept-edit-again",
                        "",
                      )
                    : null,
                  button("Close", Message.Closed()).attr("aria-label", "Close"),
                ),
              viewed._tag === "Recording"
                ? h.children.player?.()
                : h.img
                    .attr("data-kept-shown", "screenshot")
                    .attr("src", viewed.file)
                    .attr("alt", titleOf(viewed))
                    .attr("width", String(viewed.width))
                    .attr("height", String(viewed.height)),
              viewed._tag === "Recording" && viewed.failure !== null
                ? h.p.attr("role", "alert").children(viewed.failure)
                : null,
              model.listed
                ? h.aside.attr("data-kept-list", "").children(saved.map(assetButton))
                : null,
              edit !== null && viewed._tag === "Recording"
                ? h.section
                    .attr("role", "menu")
                    .attr("aria-label", "Edit recording")
                    .children(
                      editControls(edit),
                      button("Cancel", Message.CancelledEdit(), model.busy).attr(
                        "role",
                        "menuitem",
                      ),
                      button(
                        "Make the edit",
                        Message.Asked({
                          operation: Operation.Edit({ id: viewed.id, settings: edit }),
                        }),
                        model.busy,
                      ).attr("role", "menuitem"),
                    )
                : null,
              model.failed ? status() : null,
            ),
    );
  },
});

const refreshUrl = (file: string, made: number | null | undefined) => {
  if (made == null) return file;
  const url = new URL(file);
  url.searchParams.set("made", String(made));
  return url.href;
};

export function recordingsLayer(session: Session) {
  const live = session.effect;
  return Layer.mergeAll(
    recordingTrackLayer,
    Kept.toLayer(({ enabled }) =>
      enabled
        ? Effect.all([live.recordings.list, live.screenshots.list], { concurrency: 2 }).pipe(
            Effect.map(([recordings, screenshots]) => {
              const assets: Asset[] = [
                ...recordings.map((one) => {
                  const edit = one.edit;
                  return Asset.cases.Recording.make({
                    id: one.id,
                    tab: one.tab,
                    title: one.title,
                    time: one.started_at_ms,
                    state:
                      one.state === "recording"
                        ? "Recording"
                        : edit?.state === "editing"
                          ? "Editing"
                          : one.state === "failed" || edit?.state === "failed"
                            ? "Failed"
                            : "Finished",
                    failure: edit?.failure ?? one.failure,
                    file:
                      edit?.file == null
                        ? session.fileUrl(one.file)
                        : refreshUrl(session.fileUrl(edit.file), edit.made_at_ms),
                    preview: one.preview === null ? null : session.fileUrl(one.preview),
                    timeline:
                      edit?.timeline == null
                        ? null
                        : refreshUrl(session.fileUrl(edit.timeline), edit.made_at_ms),
                    settings:
                      edit === null
                        ? { ...DEFAULTS, follow: one.follow }
                        : {
                            follow: one.follow,
                            capture: edit.options.capture,
                            idle: edit.options.idle ?? "keep",
                            ripple: edit.options.ripple,
                            fps: edit.options.fps > 30 ? 60 : 30,
                          },
                  });
                }),
                ...screenshots.map((one) =>
                  Asset.cases.Screenshot.make({
                    id: one.id,
                    title: one.title,
                    time: one.taken_at_ms,
                    file: session.fileUrl(one.file),
                    preview: session.fileUrl(one.preview),
                    width: one.width,
                    height: one.height,
                  }),
                ),
              ];
              return assets.toSorted((one, other) => other.time - one.time);
            }),
          )
        : Effect.succeed([]),
    ),
    Save.toLayer(({ operation }) => {
      const completed = <A, E extends { readonly message: string }>(
        effect: Effect.Effect<A, E>,
        note: string,
      ) =>
        effect.pipe(
          Effect.match({
            onSuccess: () => Message.Finished({ note, failed: false }),
            onFailure: ({ message }) => Message.Finished({ note: message, failed: true }),
          }),
        );
      switch (operation._tag) {
        case "Start":
          return completed(
            live.recordings.start({ tab: operation.tab, follow: operation.follow }),
            "Recording started",
          );
        case "Stop":
          return completed(
            live.recordings.stop(operation.id, options(operation.settings)),
            "Recording saved",
          );
        case "Edit":
          return completed(
            live.recordings.edit(operation.id, options(operation.settings)),
            "Editing the recording",
          );
        case "Screenshot":
          return completed(live.screenshots.take(operation.tab), "Screenshot saved in the session");
      }
    }),
  );
}
