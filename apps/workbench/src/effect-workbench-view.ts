import { Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { addressOf } from "@aperture-browser/session-client";
import {
  buttonVariants,
  inputClassName,
  popoverContentClassName,
} from "@aperture-browser/ui/control-styles";
import {
  AttachStage,
  ObserveKeyboardInset,
  SaveTheme,
  WorkbenchTheme,
} from "./effect-workbench-browser.ts";
import { EffectWorkbenchFiles, FilesProps } from "./effect-workbench-files.ts";

const Tab = Schema.Struct({
  id: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  icon: Schema.NullOr(Schema.String),
  width: Schema.Number,
  height: Schema.Number,
  back: Schema.Boolean,
  forward: Schema.Boolean,
  muted: Schema.Boolean,
});

const Props = Schema.Struct({
  theme: WorkbenchTheme,
  phone: Schema.Boolean,
  typing: Schema.Boolean,
  connection: Schema.Literals(["connecting", "open", "closed"]),
  reason: Schema.String,
  restoring: Schema.Boolean,
  selected: Schema.NullOr(Schema.Number),
  tabs: Schema.Array(Tab),
  canNavigate: Schema.Boolean,
  canGiveInput: Schema.Boolean,
  canCopy: Schema.Boolean,
  canPaste: Schema.Boolean,
  canRecord: Schema.Boolean,
  picture: Schema.Literals(["video", "frames", "tiles"]),
  cursor: Schema.String,
  fit: Schema.Boolean,
  members: Schema.Array(Schema.String),
  files: FilesProps,
  pageMenu: Schema.NullOr(
    Schema.Struct({
      x: Schema.Number,
      y: Schema.Number,
      link: Schema.NullOr(Schema.String),
      image: Schema.NullOr(Schema.String),
      editable: Schema.Boolean,
    }),
  ),
});

export type WorkbenchProps = typeof Props.Type;

export const Action = UiSchema.TaggedEnum({
  SelectedTab: { tab: Schema.Number },
  ClosedTab: { tab: Schema.Number },
  OpenedTab: {},
  WentToAddress: { tab: Schema.Number, url: Schema.String },
  WentAlong: { along: Schema.Literals(["back", "forward", "reload"]) },
  ChangedPicture: { way: Schema.Literals(["video", "frames", "tiles"]) },
  ChangedPageMode: { mode: Schema.Literals(["auto", "desktop", "mobile"]) },
  FittedPicture: {},
  MutedTab: { tab: Schema.Number, muted: Schema.Boolean },
  Copied: {},
  Pasted: {},
  TookControl: {},
  TookScreenshot: {},
  StartedRecording: {},
  StoppedRecording: { id: Schema.String },
  Reconnected: {},
  OpenedKeyboard: {},
  OpenedLink: { url: Schema.String },
  CopiedImage: { url: Schema.String },
  DismissedMenu: {},
});

export const Message = UiSchema.TaggedEnum({
  Asked: { action: Action },
  FocusedAddress: {},
  ToggledPhoneTabs: {},
  ToggledPhoneOptions: {},
  OpenedPhoneAddress: {},
  ClosedPhonePanel: {},
  HidPhoneBar: {},
  ChangedSystemTheme: { dark: Schema.Boolean },
  PickedTheme: { theme: WorkbenchTheme },
  ChangedKeyboardInset: { inset: Schema.Number },
  ShowedPhoneBar: {},
  EditedAddress: { value: Schema.String },
  BlurredAddress: {},
  CancelledAddress: {},
  SubmittedAddress: {},
  StartedRecording: { id: Schema.String },
  StoppedRecording: {},
  Reported: { note: Schema.String },
});

export class WorkbenchAction extends Command.Service<WorkbenchAction>()("workbench/Action", {
  args: { action: Action },
  success: Message,
}) {}

const Field = Html.ref("Address", "input");
const watched = ({ tabs, selected }: WorkbenchProps) => tabs.find((tab) => tab.id === selected);

export const EffectWorkbench = Html.component({
  name: "EffectWorkbench",
  props: Props,
  model: Schema.Struct({
    draft: Schema.NullOr(Schema.Struct({ tab: Schema.Number, value: Schema.String })),
    recording: Schema.NullOr(Schema.String),
    systemDark: Schema.Boolean,
    theme: Schema.NullOr(WorkbenchTheme),
    keyboardInset: Schema.Number,
    phonePanel: Schema.NullOr(Schema.Literals(["tabs", "address", "options"])),
    hiddenOnPage: Schema.NullOr(Schema.Struct({ id: Schema.Number, url: Schema.String })),
    note: Schema.String,
  }),
  message: Message,
  children: ($) => ({ files: Component.child(EffectWorkbenchFiles, { props: $.props.files }) }),
}).make({
  init: () => ({
    draft: null,
    recording: null,
    note: "",
    systemDark: false,
    theme: null,
    keyboardInset: 0,
    phonePanel: null,
    hiddenOnPage: null,
  }),
  subscriptions: ({ props, model }) => [
    (model.theme ?? props.theme) === "system" &&
      HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
        Message.ChangedSystemTheme({ dark }),
      ),
  ],
  update: {
    PickedTheme: ($, { theme }) => $.evolve({ theme }).run(SaveTheme.make({ theme })),
    ChangedSystemTheme: ($, { dark }) => $.evolve({ systemDark: dark }),
    ChangedKeyboardInset: ($, { inset }) => $.evolve({ keyboardInset: inset }),
    Asked: ($, { action }) =>
      action._tag === "SelectedTab" ||
      action._tag === "OpenedTab" ||
      ($.props.phone && action._tag === "WentAlong")
        ? $.evolve({ phonePanel: null, hiddenOnPage: null }).run(WorkbenchAction.make({ action }))
        : $.run(WorkbenchAction.make({ action })),
    ToggledPhoneTabs: ($) =>
      $.evolve({
        phonePanel: $.model.phonePanel === "tabs" ? null : "tabs",
        hiddenOnPage: null,
      }),
    ToggledPhoneOptions: ($) =>
      $.evolve({
        phonePanel: $.model.phonePanel === "options" ? null : "options",
        hiddenOnPage: null,
      }),
    OpenedPhoneAddress: ($) =>
      $.evolve({ phonePanel: "address", hiddenOnPage: null }).run(
        HtmlCommand.focus(Field, () => Component.noop),
      ),
    ClosedPhonePanel: ($) => $.evolve({ phonePanel: null }),
    HidPhoneBar: ($) => {
      const current = watched($.props);
      const hidden = $.model.hiddenOnPage;
      return current === undefined ||
        $.model.phonePanel !== null ||
        (hidden?.id === current.id && hidden.url === current.url)
        ? $.model
        : $.evolve({ hiddenOnPage: { id: current.id, url: current.url } });
    },
    ShowedPhoneBar: ($) =>
      $.model.hiddenOnPage === null ? $.model : $.evolve({ hiddenOnPage: null }),
    FocusedAddress: ($) => $.run(HtmlCommand.select(Field, () => Component.noop)),
    EditedAddress: ($, { value }) =>
      $.props.selected === null ? $.model : $.evolve({ draft: { tab: $.props.selected, value } }),
    BlurredAddress: ($) =>
      $.model.phonePanel === "address"
        ? $.evolve({ draft: null, phonePanel: null })
        : $.evolve({ draft: null }),
    CancelledAddress: ($) =>
      $.evolve({ draft: null, phonePanel: null }).run(
        HtmlCommand.blur(Field, () => Component.noop),
      ),
    SubmittedAddress: ($) => {
      const current = watched($.props);
      if (current === undefined || !$.props.canNavigate) return $.model;
      const { draft } = $.model;
      const value = (draft?.tab === current.id ? draft.value : current.url).trim();
      return value === ""
        ? $.model
        : $.evolve({ draft: null, phonePanel: null }).run(
            WorkbenchAction.make({
              action: Action.WentToAddress({ tab: current.id, url: addressOf(value) }),
            }),
          );
    },
    StartedRecording: ($, { id }) => $.evolve({ recording: id, note: "Recording started" }),
    StoppedRecording: ($) => $.evolve({ recording: null, note: "Recording saved" }),
    Reported: ($, { note }) => $.evolve({ note }),
  },
  view: (h, model) => {
    const props = h.props;
    const current = watched(props);
    const navigates = props.canNavigate && current !== undefined;
    const { draft, recording, note, phonePanel, hiddenOnPage } = model;
    const barHidden =
      props.phone &&
      props.connection === "open" &&
      current !== undefined &&
      hiddenOnPage?.id === current.id &&
      hiddenOnPage.url === current.url &&
      props.files.request === null;
    const phoneButton = (
      label: string,
      message: typeof Message.Type,
      text: string,
      disabled = false,
    ) =>
      h.button
        .attr(
          "class",
          buttonVariants({ variant: "ghost", size: "sm", className: "effect-phone-button" }),
        )
        .attr("type", "button")
        .attr("aria-label", label)
        .disabled(disabled)
        .on("click", message)
        .children(text);
    const { pageMenu } = props;
    const theme = model.theme ?? props.theme;
    const value =
      draft !== null && draft.tab === props.selected ? draft.value : (current?.url ?? "");
    const action = (label: string, message: typeof Action.Type, disabled = false, text = label) =>
      h.button
        .attr(
          "class",
          buttonVariants({ variant: "ghost", size: text === label ? "sm" : "icon-sm" }),
        )
        .attr("type", "button")
        .attr("aria-label", label)
        .attr("title", label)
        .disabled(disabled)
        .on("click", Message.Asked({ action: message }))
        .children(text);
    const pictureStyle =
      current === undefined || current.height === 0
        ? ""
        : `--picture-width:${current.width}px;--picture-ratio:${current.width / current.height};cursor:${props.cursor}`;
    const status =
      props.connection === "connecting"
        ? "Connecting to the session"
        : props.connection === "closed"
          ? props.reason || "Disconnected from the session"
          : props.restoring
            ? "Restoring the session"
            : current === undefined
              ? "No tab selected"
              : "";

    const options = h.div.attr("class", `effect-menu ${popoverContentClassName}`).children(
      h.div
        .attr("class", "effect-menu-row")
        .attr("role", "group")
        .attr("aria-label", "Appearance")
        .children(
          WorkbenchTheme.literals.map((value) =>
            h.button
              .attr("type", "button")
              .attr(
                "class",
                buttonVariants({ variant: theme === value ? "secondary" : "ghost", size: "sm" }),
              )
              .attr("aria-pressed", theme === value ? "true" : "false")
              .on("click", Message.PickedTheme({ theme: value }))
              .children(value === "system" ? "System" : value === "light" ? "Light" : "Dark"),
          ),
        ),
      h.div
        .attr("class", "effect-menu-row")
        .children(
          action("Fit viewport", Action.FittedPicture(), !navigates || props.fit),
          action("Take control", Action.TookControl(), !props.canGiveInput),
          props.phone
            ? action(
                "Forward",
                Action.WentAlong({ along: "forward" }),
                !navigates || !current?.forward,
              )
            : null,
          props.phone ? action("Reload", Action.WentAlong({ along: "reload" }), !navigates) : null,
        ),
      h.div
        .attr("class", "effect-menu-row")
        .children(
          action("Copy", Action.Copied(), !props.canCopy),
          action("Paste", Action.Pasted(), !props.canPaste),
          current === undefined
            ? null
            : action(
                current.muted ? "Unmute" : "Mute",
                Action.MutedTab({ tab: current.id, muted: !current.muted }),
              ),
        ),
      h.div
        .attr("class", "effect-menu-row")
        .children(
          action("Screenshot", Action.TookScreenshot(), !props.canRecord || current === undefined),
          recording === null
            ? action("Record", Action.StartedRecording(), !props.canRecord || current === undefined)
            : action("Stop recording", Action.StoppedRecording({ id: recording })),
        ),
      h.div
        .attr("class", "effect-menu-row")
        .children(
          action("Video", Action.ChangedPicture({ way: "video" }), props.picture === "video"),
          action("Frames", Action.ChangedPicture({ way: "frames" }), props.picture === "frames"),
          action("Tiles", Action.ChangedPicture({ way: "tiles" }), props.picture === "tiles"),
        ),
      h.div
        .attr("class", "effect-menu-row")
        .children(
          action("Auto", Action.ChangedPageMode({ mode: "auto" }), !props.canGiveInput),
          action("Desktop", Action.ChangedPageMode({ mode: "desktop" }), !props.canGiveInput),
          action("Mobile", Action.ChangedPageMode({ mode: "mobile" }), !props.canGiveInput),
        ),
    );

    return h.main
      .attr(
        "class",
        theme === "dark" || (theme === "system" && model.systemDark)
          ? "aperture-root aperture-dark effect-workbench"
          : "aperture-root effect-workbench",
      )
      .attr("style", `--effect-keyboard-inset:${model.keyboardInset}px`)
      .attr("data-effect-keyboard", model.keyboardInset >= 100 ? "" : undefined)
      .onMount(
        ObserveKeyboardInset().pipe(Mount.map((inset) => Message.ChangedKeyboardInset({ inset }))),
      )
      .attr("data-effect-workbench", "")
      .attr("data-workbench-phone", props.phone ? "" : undefined)
      .attr("data-phone-panel", props.phone ? (phonePanel ?? undefined) : undefined)
      .on(
        "keydown",
        ({ key }) =>
          key !== "Escape"
            ? undefined
            : pageMenu !== null
              ? Message.Asked({ action: Action.DismissedMenu() })
              : phonePanel !== null
                ? Message.ClosedPhonePanel()
                : undefined,
        { preventDefault: true },
      )
      .children(
        h.header
          .attr("class", "effect-workbench-chrome")
          .attr("data-bar-hidden", barHidden ? "" : undefined)
          .children(
            h.div.attr("class", "effect-tabs-row").children(
              h.div
                .attr("class", "effect-tabs")
                .attr("role", "tablist")
                .attr("aria-label", "Browser tabs")
                .children(
                  props.tabs.map((tab) =>
                    h.div
                      .key(String(tab.id))
                      .attr("class", "effect-tab")
                      .attr("data-browser-tab", "")
                      .attr("data-tab", String(tab.id))
                      .children(
                        h.button
                          .attr("type", "button")
                          .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                          .attr("role", "tab")
                          .attr("aria-selected", tab.id === props.selected ? "true" : "false")
                          .attr("title", tab.title || tab.url)
                          .on(
                            "click",
                            Message.Asked({ action: Action.SelectedTab({ tab: tab.id }) }),
                          )
                          .children(
                            tab.icon === null ? null : h.img.attr("src", tab.icon).attr("alt", ""),
                            h.span(tab.title || tab.url || "New tab"),
                          ),
                        h.button
                          .attr("type", "button")
                          .attr("class", buttonVariants({ variant: "ghost", size: "icon-xs" }))
                          .attr("data-workbench-tab-close", String(tab.id))
                          .attr("aria-label", "Close tab")
                          .disabled(!props.canNavigate)
                          .on("click", Message.Asked({ action: Action.ClosedTab({ tab: tab.id }) }))
                          .children("×"),
                      ),
                  ),
                ),
              action("New tab", Action.OpenedTab(), !props.canNavigate, "+"),
              props.phone ? phoneButton("Close tabs", Message.ClosedPhonePanel(), "Done") : null,
              props.members.length > 0
                ? h.span
                    .attr("class", "effect-members")
                    .attr("title", props.members.join(", "))
                    .children(`${props.members.length} connected`)
                : null,
            ),
            h.div.attr("class", "effect-toolbar").children(
              action(
                "Back",
                Action.WentAlong({ along: "back" }),
                !navigates || !current?.back,
                "←",
              ),
              props.phone
                ? null
                : action(
                    "Forward",
                    Action.WentAlong({ along: "forward" }),
                    !navigates || !current?.forward,
                    "→",
                  ),
              props.phone
                ? null
                : action("Reload", Action.WentAlong({ along: "reload" }), !navigates, "↻"),
              props.phone
                ? phoneButton("Address", Message.OpenedPhoneAddress(), "URL", !navigates)
                : null,
              h.input
                .ref(Field)
                .attr("class", inputClassName)
                .attr("data-workbench-address", "")
                .attr("aria-label", "Address")
                .attr("placeholder", "URL or search")
                .attr("inputmode", "url")
                .attr("autocomplete", "off")
                .attr("autocapitalize", "off")
                .attr("spellcheck", "false")
                .disabled(!navigates)
                .value(value)
                .on("focus", Message.FocusedAddress())
                .on("input", ({ value }) => Message.EditedAddress({ value }))
                .on("blur", Message.BlurredAddress())
                .on(
                  "keydown",
                  ({ key, composing }) =>
                    composing
                      ? undefined
                      : key === "Enter"
                        ? Message.SubmittedAddress()
                        : key === "Escape"
                          ? Message.CancelledAddress()
                          : undefined,
                  { preventDefault: true },
                ),
              props.phone
                ? phoneButton("Tabs", Message.ToggledPhoneTabs(), String(props.tabs.length))
                : null,
              props.phone
                ? phoneButton(
                    "Keyboard",
                    Message.Asked({ action: Action.OpenedKeyboard() }),
                    "⌨",
                    !props.canGiveInput,
                  )
                : null,
              h.children.files(),
              props.phone
                ? h.div
                    .attr("class", "effect-options")
                    .children(
                      phoneButton("Workbench options", Message.ToggledPhoneOptions(), "Options"),
                      phonePanel === "options" ? options : null,
                    )
                : h.details.attr("class", "effect-options").children(
                    h.summary
                      .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                      .attr("aria-label", "Workbench options")
                      .children("Options"),
                    options,
                  ),
            ),
          ),
        h.div
          .attr("data-aperture-stage", "")
          .onMount(AttachStage())
          .attr("class", "effect-stage")
          .children(
            h.video
              .attr("data-aperture-surface", "video")
              .attr("style", pictureStyle)
              .props({
                tabIndex: -1,
                autoplay: true,
                muted: true,
                playsInline: true,
                hidden: props.picture !== "video" || current === undefined,
              }),
            h.canvas
              .attr("data-aperture-surface", "canvas")
              .attr("style", pictureStyle)
              .props({ tabIndex: -1, hidden: props.picture === "video" || current === undefined }),
            h.textarea
              .attr("data-aperture-surface", "keys")
              .attr("aria-label", "Keyboard of the session")
              .attr("autocapitalize", "off")
              .attr("autocomplete", "off")
              .attr("spellcheck", "false"),
            status === ""
              ? null
              : h.div
                  .attr("class", "effect-overlay")
                  .children(
                    h.p(status),
                    props.connection === "closed"
                      ? action("Reconnect", Action.Reconnected())
                      : null,
                    props.connection === "open" && !props.restoring && props.tabs.length === 0
                      ? action("New tab", Action.OpenedTab(), !props.canNavigate)
                      : null,
                  ),
          ),
        barHidden
          ? h.button
              .attr("type", "button")
              .attr("class", buttonVariants({ variant: "outline", className: "effect-phone-mark" }))
              .attr("aria-label", "Show workbench controls")
              .on("click", Message.ShowedPhoneBar())
              .children("Show controls")
          : null,
        props.phone && props.typing && props.canGiveInput && phonePanel === null
          ? h.button
              .attr("type", "button")
              .attr(
                "class",
                buttonVariants({ variant: "outline", className: "effect-field-keyboard" }),
              )
              .attr("data-workbench-field-keyboard", "")
              .attr("aria-label", "Show keyboard for page field")
              .on("click", Message.Asked({ action: Action.OpenedKeyboard() }))
              .children("Keyboard")
          : null,
        pageMenu === null
          ? null
          : h.div.attr("class", "effect-page-menu-layer").children(
              h.button
                .attr("class", "effect-menu-backdrop")
                .attr("aria-label", "Dismiss page menu")
                .on("click", Message.Asked({ action: Action.DismissedMenu() })),
              h.div
                .attr("class", `effect-menu effect-page-menu ${popoverContentClassName}`)
                .attr("style", `--menu-x:${pageMenu.x}px;--menu-y:${pageMenu.y}px`)
                .children(
                  action("Back", Action.WentAlong({ along: "back" }), !navigates || !current?.back),
                  action(
                    "Forward",
                    Action.WentAlong({ along: "forward" }),
                    !navigates || !current?.forward,
                  ),
                  action("Reload", Action.WentAlong({ along: "reload" }), !navigates),
                  pageMenu.link === null
                    ? null
                    : action(
                        "Open link in new tab",
                        Action.OpenedLink({ url: pageMenu.link }),
                        !props.canNavigate,
                      ),
                  pageMenu.image === null
                    ? null
                    : action(
                        "Copy image",
                        Action.CopiedImage({ url: pageMenu.image }),
                        !props.canCopy,
                      ),
                  action("Copy", Action.Copied(), !props.canCopy),
                  pageMenu.editable ? action("Paste", Action.Pasted(), !props.canPaste) : null,
                ),
            ),
        h.footer
          .attr("role", "status")
          .children(
            h.span(
              props.connection === "open"
                ? props.canGiveInput
                  ? "Connected"
                  : "View only"
                : status,
            ),
            h.span(note),
            h.span(recording === null ? props.picture : "Recording"),
          ),
      );
  },
});
