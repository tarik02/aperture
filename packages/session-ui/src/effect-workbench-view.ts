import { Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlKeyboard, HtmlSubscription } from "effect/ui/html";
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
import { Popover } from "effect/ui/kit";
import { PaintMarks } from "./effect-workbench-marks.ts";
import { PresenceProps } from "./effect-workbench-presence.ts";
import { RecordingsProps, WorkbenchRecordings } from "./effect-workbench-recordings.ts";

const Tab = Schema.Struct({
  id: Schema.Number,
  target: Schema.String,
  inspector: Schema.NullOr(Schema.String),
  title: Schema.String,
  url: Schema.String,
  icon: Schema.NullOr(Schema.String),
  width: Schema.Number,
  height: Schema.Number,
  back: Schema.Boolean,
  forward: Schema.Boolean,
  muted: Schema.Boolean,
});

const Coordinates = { x: Schema.Number, y: Schema.Number };
const Dock = Schema.Literals(["bottom", "left", "right"]);
const Inspector = Schema.Struct({ target: Schema.String, dock: Dock, size: Schema.Number });

const Props = Schema.Struct({
  theme: WorkbenchTheme,
  hostTheme: Schema.Boolean,
  phone: Schema.Boolean,
  showTabs: Schema.Boolean,
  showNavigation: Schema.Boolean,
  showAddress: Schema.Boolean,
  showMenus: Schema.Boolean,
  showFiles: Schema.Boolean,
  showSlots: Schema.Boolean,
  showClipboard: Schema.Boolean,
  showSound: Schema.Boolean,
  showRecordings: Schema.Boolean,
  canRename: Schema.Boolean,
  sidebar: Schema.Boolean,
  hostActions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      disabled: Schema.Boolean,
      destructive: Schema.Boolean,
      parted: Schema.Boolean,
    }),
  ),
  pace: Schema.NullOr(Schema.Literals(["fast", "slow", "instant"])),
  canInspect: Schema.Boolean,
  typing: Schema.Boolean,
  drawn: Schema.Boolean,
  connection: Schema.Literals(["connecting", "open", "closed"]),
  reason: Schema.String,
  restoring: Schema.Boolean,
  selected: Schema.NullOr(Schema.Number),
  tabs: Schema.Array(Tab),
  canNavigate: Schema.Boolean,
  canGiveInput: Schema.Boolean,
  canCopy: Schema.Boolean,
  canPaste: Schema.Boolean,
  recordings: RecordingsProps,
  picture: Schema.Literals(["video", "frames", "tiles"]),
  cursor: Schema.String,
  fit: Schema.Boolean,
  presence: PresenceProps,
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
  Pointed: { tab: Schema.Number, ...Coordinates },
  ClearedPointer: {},
  Drew: {
    tab: Schema.Number,
    stroke: Schema.Number,
    phase: Schema.Literals(["start", "move", "end"]),
    ...Coordinates,
  },
  ChangedLease: { way: Schema.Literals(["take", "allow", "keep", "release"]) },
  Followed: { member: Schema.NullOr(Schema.Number) },
  Reconnected: {},
  OpenedNameEditor: {},
  OpenedSidebar: {},
  SelectedHostAction: { id: Schema.String },
  ChangedPace: { pace: Schema.Literals(["fast", "slow", "instant"]) },
  OpenedKeyboard: {},
  OpenedLink: { url: Schema.String },
  CopiedImage: { url: Schema.String },
  DismissedMenu: {},
});

export const Message = UiSchema.TaggedEnum({
  Asked: { action: Action },
  ToggledDrawing: {},
  StoppedDrawing: {},
  RemotePointed: {
    member: Schema.Number,
    tab: Schema.Number,
    at: Schema.NullOr(Schema.Struct(Coordinates)),
  },
  DrewAt: {
    pointer: Schema.Number,
    phase: Schema.Literals(["start", "move", "end"]),
    ...Coordinates,
  },
  Quiet: {},
  AddressShortcut: {},
  ToggleInspector: {},
  ChangedDock: { dock: Dock },
  ResizedInspector: { delta: Schema.Number },
  StartedResize: { pointer: Schema.Number, position: Schema.Number },
  MovedResize: { pointer: Schema.Number, position: Schema.Number },
  EndedResize: { pointer: Schema.Number },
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
  Reported: { note: Schema.String },
});

export class WorkbenchAction extends Command.Service<WorkbenchAction>()("workbench/Action", {
  args: { action: Action },
  success: Message,
}) {}

const Field = Html.ref("Address", "input");
const watched = ({ tabs, selected }: WorkbenchProps) => tabs.find((tab) => tab.id === selected);
const asked = (action: typeof Action.Type) => Message.Asked({ action });
const layoutLabel = { bottom: "Below", left: "Left", right: "Right" } as const;
const resized = (size: number) => Math.max(120, Math.min(1400, size));

function workbenchKeys(props: WorkbenchProps) {
  const tab = watched(props);
  const navigates = props.showNavigation && props.canNavigate && tab !== undefined;
  const selects = props.connection === "open" && props.showTabs;
  const changesTabs = selects && props.canNavigate;
  const tabs = props.tabs;
  const index = tabs.findIndex((one) => one.id === props.selected);
  const mod = { mod: true, shift: false, whileTyping: true } as const;
  const select = (tab: typeof Tab.Type | undefined) =>
    tab === undefined ? undefined : asked(Action.SelectedTab({ tab: tab.id }));
  const rows = [
    changesTabs && { ...mod, key: "t", message: asked(Action.OpenedTab()) },
    changesTabs &&
      tab !== undefined && { ...mod, key: "w", message: asked(Action.ClosedTab({ tab: tab.id })) },
    props.showAddress &&
      props.canNavigate && { ...mod, key: "l", message: Message.AddressShortcut() },
    navigates && { ...mod, key: "r", message: asked(Action.WentAlong({ along: "reload" })) },
    navigates && {
      key: "F5",
      shift: false,
      whileTyping: true,
      message: asked(Action.WentAlong({ along: "reload" })),
    },
    navigates &&
      tab.back && {
        key: "ArrowLeft",
        alt: true,
        whileTyping: true,
        message: asked(Action.WentAlong({ along: "back" })),
      },
    navigates &&
      tab.forward && {
        key: "ArrowRight",
        alt: true,
        whileTyping: true,
        message: asked(Action.WentAlong({ along: "forward" })),
      },
    navigates &&
      tab.back && { ...mod, key: "[", message: asked(Action.WentAlong({ along: "back" })) },
    navigates &&
      tab.forward && { ...mod, key: "]", message: asked(Action.WentAlong({ along: "forward" })) },
    props.canInspect &&
      tab !== undefined && {
        key: "F12",
        shift: false,
        whileTyping: true,
        message: Message.ToggleInspector(),
      },
    props.canInspect &&
      tab !== undefined && {
        key: "i",
        ctrl: true,
        shift: true,
        whileTyping: true,
        message: Message.ToggleInspector(),
      },
    props.canInspect &&
      tab !== undefined && {
        key: "i",
        meta: true,
        alt: true,
        whileTyping: true,
        message: Message.ToggleInspector(),
      },
    selects &&
      tabs.length > 1 && {
        key: "Tab",
        ctrl: true,
        shift: false,
        whileTyping: true,
        message: select(tabs[(index + 1) % tabs.length]),
      },
    selects &&
      tabs.length > 1 && {
        key: "Tab",
        ctrl: true,
        shift: true,
        whileTyping: true,
        message: select(tabs[index < 1 ? tabs.length - 1 : index - 1]),
      },
    ...Array.from(
      { length: 9 },
      (_, i) =>
        selects && { ...mod, key: String(i + 1), message: select(i === 8 ? tabs.at(-1) : tabs[i]) },
    ),
  ];
  return HtmlKeyboard.shortcuts(
    rows.flatMap((row) => (row && row.message !== undefined ? [row] : [])),
  );
}

export const EffectWorkbench = Html.component({
  name: "EffectWorkbench",
  props: Props,
  model: Schema.Struct({
    draft: Schema.NullOr(Schema.Struct({ tab: Schema.Number, value: Schema.String })),
    inspectors: Schema.Array(Inspector),
    drawing: Schema.Boolean,
    nextStroke: Schema.Number,
    drawingPointer: Schema.NullOr(Schema.Struct({ id: Schema.Number, tab: Schema.Number })),
    cursors: Schema.Array(
      Schema.Struct({ member: Schema.Number, tab: Schema.Number, ...Coordinates }),
    ),
    resizing: Schema.NullOr(Schema.Struct({ pointer: Schema.Number, position: Schema.Number })),
    systemDark: Schema.Boolean,
    theme: Schema.NullOr(WorkbenchTheme),
    keyboardInset: Schema.Number,
    phonePanel: Schema.NullOr(Schema.Literals(["tabs", "address", "options"])),
    hiddenOnPage: Schema.NullOr(Schema.Struct({ id: Schema.Number, url: Schema.String })),
    note: Schema.String,
  }),
  message: Message,
  children: ($) => ({
    files: Component.child(EffectWorkbenchFiles, { props: $.props.files }),
    recordings:
      $.props.showRecordings && $.props.showMenus
        ? Component.child(WorkbenchRecordings, { props: $.props.recordings })
        : undefined,
  }),
}).make({
  init: () => ({
    draft: null,
    inspectors: [],
    drawing: false,
    nextStroke: 0,
    drawingPointer: null,
    cursors: [],
    resizing: null,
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
    PickedTheme: ($, { theme }) =>
      $.evolve({ theme: $.props.hostTheme ? null : theme }).run(SaveTheme.make({ theme })),
    ChangedSystemTheme: ($, { dark }) => $.evolve({ systemDark: dark }),
    ChangedKeyboardInset: ($, { inset }) => $.evolve({ keyboardInset: inset }),
    Asked: ($, { action }) =>
      action._tag === "SelectedTab" ||
      action._tag === "OpenedTab" ||
      action._tag === "OpenedSidebar" ||
      action._tag === "SelectedHostAction" ||
      ($.props.phone && action._tag === "WentAlong")
        ? $.evolve({ phonePanel: null, hiddenOnPage: null }).run(WorkbenchAction.make({ action }))
        : $.run(WorkbenchAction.make({ action })),
    ToggledDrawing: ($) =>
      $.evolve({ drawing: !$.model.drawing, drawingPointer: null, phonePanel: null }),
    StoppedDrawing: ($) =>
      $.evolve({ drawing: false, drawingPointer: null }).run(
        WorkbenchAction.make({ action: Action.ClearedPointer() }),
      ),
    RemotePointed: ($, { member, tab, at }) => {
      const remaining = $.model.cursors.filter(
        (cursor) => cursor.member !== member && cursor.tab === tab,
      );
      return $.evolve({
        cursors: at === null ? remaining : [...remaining, { member, tab, ...at }],
      });
    },
    DrewAt: ($, { pointer, phase, x, y }) => {
      const tab = $.props.selected;
      if (!$.model.drawing || tab === null) return $.model;
      const active = $.model.drawingPointer;
      if (phase === "start") {
        if (active?.tab === tab) return $.model;
        const stroke = $.model.nextStroke + 1;
        return $.evolve({ nextStroke: stroke, drawingPointer: { id: pointer, tab } }).run(
          WorkbenchAction.make({ action: Action.Drew({ tab, stroke, phase, x, y }) }),
        );
      }
      if (active?.id !== pointer || active.tab !== tab) {
        return phase === "move"
          ? $.run(WorkbenchAction.make({ action: Action.Pointed({ tab, x, y }) }))
          : $.model;
      }
      return $.evolve({ drawingPointer: phase === "end" ? null : active }).run(
        WorkbenchAction.make({
          action: Action.Drew({ tab, stroke: $.model.nextStroke, phase, x, y }),
        }),
      );
    },
    Quiet: ($) => $.model,
    AddressShortcut: ($) =>
      $.evolve({ phonePanel: $.props.phone ? "address" : null, hiddenOnPage: null }).run(
        HtmlCommand.focus(Field, () => Component.noop),
      ),
    ToggleInspector: ($) => {
      const current = watched($.props);
      if (!$.props.canInspect || current === undefined) return $.model;
      const live = $.model.inspectors.filter((one) =>
        $.props.tabs.some((tab) => tab.target === one.target),
      );
      return $.evolve({
        resizing: null,
        inspectors: live.some((one) => one.target === current.target)
          ? live.filter((one) => one.target !== current.target)
          : [...live, { target: current.target, dock: "bottom", size: 320 }],
      });
    },
    ChangedDock: ($, { dock }) => {
      const target = watched($.props)?.target;
      return $.evolve({
        resizing: null,
        inspectors: $.model.inspectors.map((one) =>
          one.target === target ? { ...one, dock } : one,
        ),
      });
    },
    ResizedInspector: ($, { delta }) => {
      const target = watched($.props)?.target;
      return $.evolve({
        inspectors: $.model.inspectors.map((one) =>
          one.target === target ? { ...one, size: resized(one.size + delta) } : one,
        ),
      });
    },
    StartedResize: ($, { pointer, position }) => $.evolve({ resizing: { pointer, position } }),
    MovedResize: ($, { pointer, position }) => {
      const { resizing } = $.model;
      if (resizing?.pointer !== pointer) return $.model;
      const target = watched($.props)?.target;
      return $.evolve({
        resizing: { pointer, position },
        inspectors: $.model.inspectors.map((one) =>
          one.target === target
            ? {
                ...one,
                size: resized(
                  one.size + (position - resizing.position) * (one.dock === "left" ? 1 : -1),
                ),
              }
            : one,
        ),
      });
    },
    EndedResize: ($, { pointer }) =>
      $.model.resizing?.pointer === pointer ? $.evolve({ resizing: null }) : $.model,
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
    Reported: ($, { note }) => $.evolve({ note }),
  },
  view: (h, model) => {
    const props = h.props;
    const current = watched(props);
    const navigates = props.canNavigate && current !== undefined;
    const shortcut = workbenchKeys(props);
    const inspector = props.canInspect
      ? model.inspectors.find((one) => one.target === current?.target)
      : undefined;
    const { draft, note, phonePanel, hiddenOnPage } = model;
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

    const { members: arrived, lease } = props.presence;
    const members =
      arrived.length === 0
        ? null
        : h.div
            .attr("class", "effect-members")
            .attr("data-session-presence", "")
            .attr("aria-label", "Members of the session")
            .children(
              arrived.map((member) => {
                const label = member.you ? `${member.label} (you)` : member.label;
                const canFollow = props.showTabs && !member.you;
                const button = h.button
                  .key(String(member.id))
                  .attr("type", "button")
                  .attr("aria-label", label)
                  .attr("title", label)
                  .attr("class", "effect-member")
                  .attr("style", `--member-color:${member.color}`)
                  .attr("data-holds", member.holds ? "" : undefined)
                  .disabled(!canFollow)
                  .children(member.initials);
                return canFollow
                  ? button
                      .attr("data-member-follow", String(member.id))
                      .attr("aria-pressed", member.followed ? "true" : "false")
                      .on(
                        "click",
                        asked(Action.Followed({ member: member.followed ? null : member.id })),
                      )
                  : button;
              }),
            );
    const leaseControls =
      lease === null
        ? props.connection === "open" && !props.canGiveInput
          ? h.span("View only")
          : null
        : lease._tag === "Request"
          ? [
              action(`Allow ${lease.asker} the lease`, Action.ChangedLease({ way: "allow" })),
              action("Keep the lease", Action.ChangedLease({ way: "keep" })),
            ]
          : action(
              lease.takes ? "Take the lease" : "Ask for the lease",
              Action.ChangedLease({ way: "take" }),
              lease.asked !== "none" && !lease.takes,
            );
    const leaseNotice =
      lease === null
        ? null
        : lease._tag === "Request"
          ? h.div
              .attr("class", "effect-lease effect-lease-request")
              .attr("data-session-lease", "asked-of-you")
              .attr("role", "region")
              .attr("aria-label", "Someone asks for this tab")
              .children(
                h.span(`${lease.asker} asks for this tab`),
                h.div.children(
                  action("Keep", Action.ChangedLease({ way: "keep" })),
                  action("Allow", Action.ChangedLease({ way: "allow" })),
                ),
              )
          : h.div
              .attr("class", "effect-lease")
              .attr("role", "status")
              .attr(
                "data-session-lease",
                lease.asked === "you"
                  ? "you-asked"
                  : lease.asked === "other"
                    ? "theirs-asked"
                    : "theirs",
              )
              .children(
                h.span(`${lease.holder} holds this tab`),
                lease.asked === "you"
                  ? h.span("Asked")
                  : action(
                      lease.takes ? "Take the lease" : "Ask for the lease",
                      Action.ChangedLease({ way: "take" }),
                      lease.asked === "other" && !lease.takes,
                    ),
              );
    const sidebarButton = (phone: boolean) =>
      h.button
        .attr("type", "button")
        .attr("data-console-sidebar-trigger", "")
        .attr("aria-label", "Open the sidebar")
        .attr("class", buttonVariants({ variant: "ghost", size: phone ? "sm" : "icon-sm" }))
        .on("click", asked(Action.OpenedSidebar()))
        .children(phone ? "Open the sidebar" : "☰");
    const options = h.div
      .attr(
        "class",
        `effect-menu ${props.phone ? "" : "effect-positioned-menu"} ${popoverContentClassName}`,
      )
      .attr("data-slot", "dropdown-menu-content")
      .children(
        props.sidebar && props.phone ? sidebarButton(true) : null,
        props.hostActions.length === 0
          ? null
          : h.details.attr("class", "effect-host-actions").children(
              h.summary
                .attr("data-console-session-submenu", "")
                .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                .children("Session"),
              props.hostActions.map((one) =>
                h.button
                  .key(one.id)
                  .attr("type", "button")
                  .attr(
                    "class",
                    buttonVariants({
                      variant: one.destructive ? "destructive" : "ghost",
                      size: "sm",
                    }),
                  )
                  .attr("data-parted", one.parted ? "" : undefined)
                  .disabled(one.disabled)
                  .on("click", asked(Action.SelectedHostAction({ id: one.id })))
                  .children(one.label),
              ),
            ),
        props.pace === null
          ? null
          : h.details.attr("class", "effect-host-actions").children(
              h.summary
                .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                .children("Automation pace"),
              (["instant", "fast", "slow"] as const).map((pace) =>
                h.button
                  .attr("type", "button")
                  .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                  .attr("aria-pressed", props.pace === pace ? "true" : "false")
                  .on("click", asked(Action.ChangedPace({ pace })))
                  .children(pace === "fast" ? "Fast" : pace === "instant" ? "Instant" : "Slow"),
              ),
            ),
        props.canInspect && inspector === undefined
          ? h.button
              .attr("type", "button")
              .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
              .disabled(current === undefined)
              .on("click", Message.ToggleInspector())
              .children("DevTools")
          : null,
        props.canRename
          ? h.button
              .attr("type", "button")
              .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
              .attr("data-console-guest-rename", "")
              .on("click", Message.Asked({ action: Action.OpenedNameEditor() }))
              .children("Your name")
          : null,
        h.div
          .attr("class", "effect-menu-row")
          .attr("data-workbench-menu-group", "")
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
          .attr("data-workbench-menu-group", "")
          .children(
            action("Fit viewport", Action.FittedPicture(), !navigates || props.fit),
            leaseControls,
            props.phone && props.showNavigation
              ? action(
                  "Forward",
                  Action.WentAlong({ along: "forward" }),
                  !navigates || !current?.forward,
                )
              : null,
            props.phone && props.showNavigation
              ? action("Reload", Action.WentAlong({ along: "reload" }), !navigates)
              : null,
          ),
        h.div
          .attr("class", "effect-menu-row")
          .attr("data-workbench-menu-group", "")
          .children(
            props.showClipboard
              ? [
                  action("Copy", Action.Copied(), !props.canCopy),
                  action("Paste", Action.Pasted(), !props.canPaste),
                ]
              : null,
            !props.showSound || current === undefined
              ? null
              : action(
                  current.muted ? "Unmute" : "Mute",
                  Action.MutedTab({ tab: current.id, muted: !current.muted }),
                ),
          ),
        h.div
          .attr("class", "effect-menu-row")
          .attr("data-workbench-menu-group", "")
          .children(
            action("Video", Action.ChangedPicture({ way: "video" }), props.picture === "video"),
            action("Frames", Action.ChangedPicture({ way: "frames" }), props.picture === "frames"),
            action("Tiles", Action.ChangedPicture({ way: "tiles" }), props.picture === "tiles"),
          ),
        h.div
          .attr("class", "effect-menu-row")
          .attr("data-workbench-menu-group", "")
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
      .attr("data-single-tab", props.showTabs ? undefined : "")
      .attr("data-workbench-phone", props.phone ? "" : undefined)
      .attr("data-phone-panel", props.phone ? (phonePanel ?? undefined) : undefined)
      .on(
        "keydown",
        (event) =>
          event.key !== "Escape"
            ? shortcut(event)
            : model.drawing
              ? Message.StoppedDrawing()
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
            h.div
              .attr("class", "effect-tabs-row")
              .attr("data-workbench-titlebar", props.phone || !props.showTabs ? undefined : "")
              .children(
                props.sidebar && !props.phone ? sidebarButton(false) : null,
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
                              tab.icon === null
                                ? null
                                : h.img.attr("src", tab.icon).attr("alt", ""),
                              h.span(tab.title || tab.url || "New tab"),
                            ),
                          h.button
                            .attr("type", "button")
                            .attr("class", buttonVariants({ variant: "ghost", size: "icon-xs" }))
                            .attr("data-workbench-tab-close", String(tab.id))
                            .attr("aria-label", "Close tab")
                            .disabled(!props.canNavigate)
                            .on(
                              "click",
                              Message.Asked({ action: Action.ClosedTab({ tab: tab.id }) }),
                            )
                            .children("×"),
                        ),
                    ),
                  ),
                action("New tab", Action.OpenedTab(), !props.canNavigate, "+"),
                props.phone ? phoneButton("Close tabs", Message.ClosedPhonePanel(), "Done") : null,
                members,
              ),
            h.div
              .attr("class", "effect-toolbar")
              .attr("data-workbench-toolbar", props.phone ? undefined : "")
              .children(
                props.showSlots ? h.slot.attr("name", "toolbar-start") : null,
                !props.showNavigation
                  ? null
                  : action(
                      "Back",
                      Action.WentAlong({ along: "back" }),
                      !navigates || !current?.back,
                      "←",
                    ),
                props.phone || !props.showNavigation
                  ? null
                  : action(
                      "Forward",
                      Action.WentAlong({ along: "forward" }),
                      !navigates || !current?.forward,
                      "→",
                    ),
                props.phone || !props.showNavigation
                  ? null
                  : action("Reload", Action.WentAlong({ along: "reload" }), !navigates, "↻"),
                props.phone && props.showAddress
                  ? phoneButton("Address", Message.OpenedPhoneAddress(), "URL", !navigates)
                  : null,
                !props.showAddress
                  ? null
                  : h.input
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
                        (event) =>
                          event.composing
                            ? undefined
                            : event.key === "Enter"
                              ? Message.SubmittedAddress()
                              : event.key === "Escape"
                                ? Message.CancelledAddress()
                                : shortcut(event),
                        { preventDefault: true },
                      ),
                props.phone && props.showTabs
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
                props.showFiles && props.showMenus ? h.children.files() : null,
                arrived.length < 2 && !model.drawing
                  ? null
                  : h.button
                      .attr("type", "button")
                      .attr(
                        "class",
                        buttonVariants({
                          variant: model.drawing ? "secondary" : "ghost",
                          size: "sm",
                        }),
                      )
                      .attr("data-workbench-draw", "")
                      .attr("aria-pressed", model.drawing ? "true" : "false")
                      .attr(
                        "aria-label",
                        model.drawing ? "Stop drawing" : "Draw over the page for the others",
                      )
                      .on(
                        "click",
                        model.drawing ? Message.StoppedDrawing() : Message.ToggledDrawing(),
                      )
                      .children(model.drawing ? "Stop drawing" : "Draw"),
                h.children.recordings?.(),
                props.showTabs ? null : members,
                !props.showMenus
                  ? null
                  : props.phone
                    ? h.div
                        .attr("class", "effect-options")
                        .children(
                          phoneButton(
                            "Workbench options",
                            Message.ToggledPhoneOptions(),
                            "Options",
                          ).attr("data-workbench-menu", ""),
                          phonePanel === "options" ? options : null,
                        )
                    : Popover(h, {
                        props: {
                          open: phonePanel === "options",
                          align: "end",
                          sideOffset: 5,
                          positionMethod: "fixed",
                          collisionAvoidance: { side: "none", align: "shift" },
                        },
                        onEmit: {
                          RequestedOpen: () => Message.ToggledPhoneOptions(),
                          RequestedClose: () => Message.ClosedPhonePanel(),
                          Settled: () => undefined,
                        },
                        view: (popover) =>
                          h.div(
                            popover
                              .trigger({
                                element: h.button
                                  .attr("type", "button")
                                  .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                                  .attr("aria-label", "Workbench options")
                                  .attr("data-workbench-menu", ""),
                              })
                              .children("Options"),
                            popover
                              .portal(h.div)
                              ?.children(
                                popover.positioner(h.div).children(popover.popup(options)),
                              ),
                          ),
                      }),
                inspector === undefined
                  ? null
                  : h.details.attr("class", "effect-options").children(
                      h.summary
                        .attr("class", buttonVariants({ variant: "secondary", size: "sm" }))
                        .attr("data-workbench-devtools", "")
                        .children("DevTools"),
                      h.div.attr("class", `effect-menu ${popoverContentClassName}`).children(
                        h.div
                          .attr("class", "effect-menu-row")
                          .attr("data-workbench-menu-group", "")
                          .attr("role", "group")
                          .attr("aria-label", "DevTools position")
                          .children(
                            Dock.literals.map((dock) =>
                              h.button
                                .attr("type", "button")
                                .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                                .attr("aria-pressed", inspector.dock === dock ? "true" : "false")
                                .on("click", Message.ChangedDock({ dock }))
                                .children(layoutLabel[dock]),
                            ),
                          ),
                        h.button
                          .attr("type", "button")
                          .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                          .on("click", Message.ToggleInspector())
                          .children("Close DevTools"),
                      ),
                    ),
                props.showSlots ? h.slot.attr("name", "toolbar-end") : null,
              ),
          ),
        h.div
          .attr("class", "effect-workbench-panes")
          .attr("data-devtools-dock", inspector?.dock)
          .attr("data-devtools-resizing", model.resizing === null ? undefined : "")
          .attr(
            "style",
            inspector === undefined ? undefined : `--inspector-size:${inspector.size}px`,
          )
          .children(
            h.div
              .attr("data-aperture-stage", "")
              .attr("data-aperture-drawn", props.drawn ? "" : undefined)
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
                  .props({
                    tabIndex: -1,
                    hidden: props.picture === "video" || current === undefined,
                  }),
                h.textarea
                  .attr("data-aperture-surface", "keys")
                  .attr("aria-label", "Keyboard of the session")
                  .attr("autocapitalize", "off")
                  .attr("autocomplete", "off")
                  .attr("spellcheck", "false"),
                current === undefined || arrived.length === 0
                  ? null
                  : h.div
                      .key(current.target)
                      .attr("class", "effect-marks")
                      .attr("data-member-marks", model.drawing ? "drawing" : "")
                      .attr("style", pictureStyle)
                      .on(
                        "pointerdown",
                        ({ pointerId, button, x, y }) =>
                          model.drawing && button === 0
                            ? Message.DrewAt({ pointer: pointerId, phase: "start", x, y })
                            : undefined,
                        { capturePointer: true, preventDefault: true },
                      )
                      .on("pointermove", ({ pointerId, x, y }) =>
                        model.drawing
                          ? Message.DrewAt({ pointer: pointerId, phase: "move", x, y })
                          : undefined,
                      )
                      .on("pointerleave", asked(Action.ClearedPointer()))
                      .on("pointerup", ({ pointerId, x, y }) =>
                        Message.DrewAt({ pointer: pointerId, phase: "end", x, y }),
                      )
                      .on("pointercancel", ({ pointerId, x, y }) =>
                        Message.DrewAt({ pointer: pointerId, phase: "end", x, y }),
                      )
                      .children(
                        h.canvas.onMount(PaintMarks()).attr("aria-hidden", "true"),
                        model.cursors.map(({ member, x, y, tab }) => {
                          const person = arrived.find((one) => one.id === member);
                          if (
                            person === undefined ||
                            tab !== current.id ||
                            person.you ||
                            current.width <= 0 ||
                            current.height <= 0
                          )
                            return null;
                          return h.span
                            .key(String(member))
                            .attr("class", "effect-member-pointer")
                            .attr("data-member-pointer", String(member))
                            .attr(
                              "style",
                              `left:${(x / current.width) * 100}%;top:${(y / current.height) * 100}%;--member-color:${person.color}`,
                            )
                            .children(person.label);
                        }),
                      ),
                leaseNotice,
                status === ""
                  ? null
                  : h.div
                      .attr("class", "effect-overlay")
                      .attr("data-session-closed", props.connection === "closed" ? "" : undefined)
                      .attr(
                        "data-session-empty",
                        props.connection === "open" && !props.restoring && props.tabs.length === 0
                          ? ""
                          : undefined,
                      )
                      .children(
                        h.p(status),
                        props.connection === "closed"
                          ? action("Reconnect", Action.Reconnected())
                          : null,
                        props.showTabs &&
                          props.connection === "open" &&
                          !props.restoring &&
                          props.tabs.length === 0
                          ? action("New tab", Action.OpenedTab(), !props.canNavigate)
                          : null,
                      ),
              ),
            inspector === undefined
              ? null
              : h.div
                  .attr("class", "effect-inspector-divider")
                  .attr("aria-label", "Resize DevTools")
                  .attr("role", "separator")
                  .attr("aria-orientation", inspector.dock === "bottom" ? "horizontal" : "vertical")
                  .attr("tabindex", "0")
                  .on(
                    "pointerdown",
                    (event) =>
                      event.button === 0
                        ? Message.StartedResize({
                            pointer: event.pointerId,
                            position: inspector.dock === "bottom" ? event.y : event.x,
                          })
                        : undefined,
                    { capturePointer: true, preventDefault: true },
                  )
                  .on("pointermove", (event) =>
                    model.resizing === null
                      ? undefined
                      : Message.MovedResize({
                          pointer: event.pointerId,
                          position: inspector.dock === "bottom" ? event.y : event.x,
                        }),
                  )
                  .on("pointerup", ({ pointerId }) => Message.EndedResize({ pointer: pointerId }))
                  .on("pointercancel", ({ pointerId }) =>
                    Message.EndedResize({ pointer: pointerId }),
                  )
                  .on(
                    "keydown",
                    ({ key }) => {
                      const before = inspector.dock === "bottom" ? "ArrowUp" : "ArrowLeft";
                      const after = inspector.dock === "bottom" ? "ArrowDown" : "ArrowRight";
                      const grow = inspector.dock === "left" ? after : before;
                      return key === before || key === after
                        ? Message.ResizedInspector({ delta: key === grow ? 24 : -24 })
                        : undefined;
                    },
                    { preventDefault: true },
                  ),
            props.canInspect
              ? props.tabs.flatMap((tab) =>
                  tab.inspector === null ||
                  !model.inspectors.some((one) => one.target === tab.target)
                    ? []
                    : [
                        h.iframe
                          .key(tab.target)
                          .attr("class", "effect-inspector")
                          .attr("src", tab.inspector)
                          .attr("title", "Browser DevTools")
                          .attr("data-devtools-target", tab.target)
                          .attr("referrerpolicy", "no-referrer")
                          .attr("allow", "clipboard-read; clipboard-write")
                          .attr("hidden", inspector?.target === tab.target ? undefined : ""),
                      ],
                )
              : null,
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
                  props.showClipboard ? action("Copy", Action.Copied(), !props.canCopy) : null,
                  props.showClipboard && pageMenu.editable
                    ? action("Paste", Action.Pasted(), !props.canPaste)
                    : null,
                ),
            ),
        h.footer
          .attr(
            "data-session-view-only",
            props.connection === "open" && !props.canGiveInput ? "" : undefined,
          )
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
            h.span(props.picture),
          ),
      );
  },
});
