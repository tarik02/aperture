import { Clock, Effect, Schema } from "effect";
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
  StorePointers,
  WorkbenchTheme,
} from "./effect-workbench-browser.ts";
import { EffectWorkbenchFiles, FilesProps } from "./effect-workbench-files.ts";
import { ContextMenu, Drawer, Menu, PreviewCard } from "effect/ui/kit";
import { uiIcon, type UiIcon } from "@aperture-browser/ui/icons";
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
  preview: Schema.String,
  cardPicture: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  back: Schema.Boolean,
  forward: Schema.Boolean,
  muted: Schema.Boolean,
  sounds: Schema.Boolean,
  asksForFiles: Schema.Boolean,
  mode: Schema.Literals(["auto", "desktop", "mobile"]),
  mobile: Schema.Boolean,
});

const Coordinates = { x: Schema.Number, y: Schema.Number };
const DesktopSection = Schema.Literals(["session", "pageMode", "automation", "appearance"]);
const PhoneSection = Schema.Literals([...DesktopSection.literals, "view", "picture", "clipboard"]);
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
  pointers: Schema.Boolean,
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
  ClosedTabs: { tabs: Schema.Array(Schema.Number) },
  MovedTab: { tab: Schema.Number, before: Schema.NullOr(Schema.Number) },
  DuplicatedTab: { tab: Schema.Number, url: Schema.String },
  CopiedUrl: { url: Schema.String },
  SelectedAll: {},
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
  PhoneOrientation: { wide: Schema.Boolean },
  OpenedPhoneSection: { section: PhoneSection },
  LeftPhoneSection: {},
  StartedBarSwipe: { pointer: Schema.Number, at: Schema.Number, mark: Schema.Boolean },
  FinishedBarSwipe: { pointer: Schema.Number, at: Schema.Number },
  CancelledBarSwipe: {},
  GonePhoneBar: {},
  StartedCardSwipe: { tab: Schema.Number, pointer: Schema.Number, ...Coordinates },
  EndedCardSwipe: {},
  SwipedCard: { tab: Schema.Number },
  OpenedPhoneFiles: {},
  OpenedPhoneRecordings: {},
  ClosedPhoneSurface: {},
  SnappedMenu: { height: Schema.Literals([0.5, 1]) },
  OpenedTabMenu: { tab: Schema.Number },
  ClosedTabMenu: {},
  FailedFavicon: { source: Schema.String },
  OpenedTabPreview: { id: Schema.Number },
  LeftTabPreview: {},
  ClosedTabPreview: {},
  FetchedTabPreview: { id: Schema.Number, page: Schema.String, image: Schema.String },
  LoadedTabPreview: { id: Schema.Number, page: Schema.String, image: Schema.String },
  OpenedDesktopSection: { section: DesktopSection },
  ClosedDesktopSection: { section: DesktopSection },
  OpenedPictureMenu: {},
  ClosedPictureMenu: {},
  ToggledPointers: {},
  AddressShortcut: {},
  ToggleInspector: {},
  ChangedDock: { dock: Dock },
  ResizedInspector: { delta: Schema.Number },
  StartedResize: { pointer: Schema.Number, position: Schema.Number },
  MovedResize: { pointer: Schema.Number, position: Schema.Number },
  EndedResize: { pointer: Schema.Number },
  FocusedAddress: {},
  ToggledPhoneTabs: {},
  OpenedPhonePeople: {},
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
  ClearedReport: {},
});

export class WorkbenchAction extends Command.Service<WorkbenchAction>()("workbench/Action", {
  args: { action: Action },
  success: Message,
}) {}

const PreviewImage = Schema.Struct({
  id: Schema.Number,
  page: Schema.String,
  image: Schema.String,
});
const FetchTabPreview = Command.make(
  "FetchTabPreview",
  { args: { id: Schema.Number, page: Schema.String, source: Schema.String }, mode: "switch" },
  ({ id, page, source }) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      const url = new URL(source);
      url.searchParams.set("at", String(now));
      return Message.FetchedTabPreview({ id, page, image: url.href });
    }),
);
const HideReport = Command.make("HideWorkbenchReport", { mode: "switch" }, () =>
  Effect.sleep("4 seconds").pipe(Effect.as(Message.ClearedReport())),
);

const EndTabPreview = Command.make("EndTabPreview", { mode: "switch" }, () =>
  Effect.sleep("80 millis").pipe(Effect.as(Message.ClosedTabPreview())),
);
const triggerForTab = (tab: typeof Tab.Type) => `workbench-preview-${tab.id}`;
function tabTitle(tab: typeof Tab.Type) {
  if (tab.title.trim() !== "") return tab.title;
  if (tab.url === "") return "about:blank";
  if (!URL.canParse(tab.url)) return tab.url;
  const url = new URL(tab.url);
  return url.host === "" ? tab.url : url.host + (url.pathname === "/" ? "" : url.pathname);
}

function siteName(url: string) {
  if (!URL.canParse(url)) return url || "about:blank";
  const parsed = new URL(url);
  return parsed.host === ""
    ? parsed.protocol.replace(/:$/u, "")
    : parsed.host.replace(/^www\./u, "");
}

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
    pictureMenu: Schema.Boolean,
    desktopSection: Schema.NullOr(DesktopSection),
    tabMenu: Schema.NullOr(Schema.Number),
    previewTab: Schema.NullOr(Schema.Number),
    preview: Schema.NullOr(PreviewImage),
    cachedPreviews: Schema.Array(PreviewImage),
    failedIcons: Schema.Array(Schema.String),
    phoneWide: Schema.Boolean,
    barSwipe: Schema.NullOr(
      Schema.Struct({ pointer: Schema.Number, at: Schema.Number, mark: Schema.Boolean }),
    ),
    markGone: Schema.Boolean,
    cardSwipe: Schema.NullOr(
      Schema.Struct({ tab: Schema.Number, pointer: Schema.Number, ...Coordinates }),
    ),
    swipedTab: Schema.NullOr(Schema.Number),
    phonePath: Schema.Array(PhoneSection),
    phoneSurface: Schema.NullOr(Schema.Literals(["files", "recordings"])),
    menuHeight: Schema.Literals([0.5, 1]),
    nextStroke: Schema.Number,
    drawingPointer: Schema.NullOr(Schema.Struct({ id: Schema.Number, tab: Schema.Number })),
    cursors: Schema.Array(
      Schema.Struct({ member: Schema.Number, tab: Schema.Number, ...Coordinates }),
    ),
    resizing: Schema.NullOr(Schema.Struct({ pointer: Schema.Number, position: Schema.Number })),
    systemDark: Schema.Boolean,
    theme: Schema.NullOr(WorkbenchTheme),
    keyboardInset: Schema.Number,
    phonePanel: Schema.NullOr(Schema.Literals(["tabs", "address", "options", "people"])),
    hiddenOnPage: Schema.NullOr(Schema.Struct({ id: Schema.Number, url: Schema.String })),
    note: Schema.String,
  }),
  message: Message,
  children: ($) => ({
    files: Component.child(EffectWorkbenchFiles, {
      props: {
        ...$.props.files,
        openedByHost: $.model.phoneSurface === "files",
        wide: $.model.phoneWide,
        hideTrigger: $.props.phone,
      },
      onEmit: { Closed: () => Message.ClosedPhoneSurface() },
    }),
    recordings:
      $.props.showRecordings && $.props.showMenus
        ? Component.child(WorkbenchRecordings, {
            props: {
              ...$.props.recordings,
              openedByHost: $.model.phoneSurface === "recordings",
              hideTrigger: $.props.phone,
            },
            onEmit: { Closed: () => Message.ClosedPhoneSurface() },
          })
        : undefined,
  }),
}).make({
  init: () => ({
    draft: null,
    inspectors: [],
    drawing: false,
    pictureMenu: false,
    desktopSection: null,
    tabMenu: null,
    previewTab: null,
    preview: null,
    cachedPreviews: [],
    failedIcons: [],
    phoneWide: false,
    barSwipe: null,
    markGone: false,
    cardSwipe: null,
    swipedTab: null,
    phonePath: [],
    phoneSurface: null,
    menuHeight: 0.5,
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
    props.phone &&
      HtmlSubscription.onMediaQuery("(orientation: landscape)", (wide) =>
        Message.PhoneOrientation({ wide }),
      ),
    (model.theme ?? props.theme) === "system" &&
      HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
        Message.ChangedSystemTheme({ dark }),
      ),
  ],
  update: {
    PickedTheme: ($, { theme }) =>
      $.evolve({
        theme: $.props.hostTheme ? null : theme,
        ...($.props.phone ? {} : { phonePanel: null, desktopSection: null }),
      }).run(SaveTheme.make({ theme })),
    ChangedSystemTheme: ($, { dark }) => $.evolve({ systemDark: dark }),
    ChangedKeyboardInset: ($, { inset }) => $.evolve({ keyboardInset: inset }),
    Asked: ($, { action }) =>
      action._tag === "ChangedPicture"
        ? $.evolve({ pictureMenu: false }).run(WorkbenchAction.make({ action }))
        : action._tag === "SelectedTab" ||
            action._tag === "OpenedTab" ||
            action._tag === "OpenedSidebar" ||
            action._tag === "SelectedHostAction" ||
            ($.props.phone && action._tag === "WentAlong")
          ? $.evolve({ phonePanel: null, hiddenOnPage: null, previewTab: null, preview: null }).run(
              WorkbenchAction.make({ action }),
            )
          : $.evolve({
              tabMenu: null,
              ...($.props.phone ? {} : { phonePanel: null, desktopSection: null }),
            }).run(WorkbenchAction.make({ action })),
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
    PhoneOrientation: ($, { wide }) => $.evolve({ phoneWide: wide }),
    StartedCardSwipe: ($, point) => $.evolve({ cardSwipe: point, swipedTab: null }),
    EndedCardSwipe: ($) => $.evolve({ cardSwipe: null }),
    SwipedCard: ($, { tab }) =>
      $.evolve({ cardSwipe: null, swipedTab: tab }).run(
        WorkbenchAction.make({ action: Action.ClosedTab({ tab }) }),
      ),
    StartedBarSwipe: ($, swipe) => $.evolve({ barSwipe: swipe }),
    CancelledBarSwipe: ($) => $.evolve({ barSwipe: null }),
    GonePhoneBar: ($) => $.evolve({ markGone: true }),
    FinishedBarSwipe: ($, { pointer, at }) => {
      const swipe = $.model.barSwipe;
      if (swipe?.pointer !== pointer) return $.model;
      const delta = at - swipe.at;
      const next = { ...$.model, barSwipe: null };
      if (swipe.mark) {
        if (delta > 8) return { ...next, markGone: true };
        if (delta < -8) return { ...next, markGone: false, hiddenOnPage: null };
        return next;
      }
      const current = watched($.props);
      if (delta > 24 && $.model.phonePanel === null && current !== undefined) {
        return { ...next, hiddenOnPage: { id: current.id, url: current.url } };
      }
      if (delta < -24 && $.props.showTabs) {
        return {
          ...next,
          phonePanel: "tabs",
          menuHeight: 0.5,
          cardSwipe: null,
          swipedTab: null,
          hiddenOnPage: null,
        };
      }
      return next;
    },
    OpenedPhoneSection: ($, { section }) =>
      $.evolve({ phonePath: [...$.model.phonePath, section] }),
    LeftPhoneSection: ($) => $.evolve({ phonePath: $.model.phonePath.slice(0, -1) }),
    OpenedPhoneFiles: ($) => $.evolve({ phonePanel: null, phoneSurface: "files" }),
    OpenedPhoneRecordings: ($) => $.evolve({ phonePanel: null, phoneSurface: "recordings" }),
    ClosedPhoneSurface: ($) => $.evolve({ phoneSurface: null }),
    SnappedMenu: ($, { height }) => $.evolve({ menuHeight: height }),
    OpenedTabMenu: ($, { tab }) => $.evolve({ tabMenu: tab, previewTab: null, preview: null }),
    ClosedTabMenu: ($) => $.evolve({ tabMenu: null }),
    FailedFavicon: ($, { source }) =>
      $.evolve({
        failedIcons: [source, ...$.model.failedIcons.filter((one) => one !== source)].slice(0, 64),
      }),
    OpenedTabPreview: ($, { id }) => {
      const tab = $.props.tabs.find((one) => one.id === id);
      if (tab === undefined || $.props.selected === id) return $.model;
      if ($.model.previewTab === id) return $.run(Command.interrupt(EndTabPreview));
      return $.evolve({ previewTab: id, preview: null })
        .run(Command.interrupt(EndTabPreview))
        .run(FetchTabPreview.make({ id, page: tab.url, source: tab.preview }));
    },
    LeftTabPreview: ($) => $.run(EndTabPreview.make()),
    ClosedTabPreview: ($) =>
      $.evolve({ previewTab: null, preview: null }).run(Command.interrupt(FetchTabPreview)),
    FetchedTabPreview: ($, { id, page, image }) =>
      $.model.previewTab === id ? $.evolve({ preview: { id, page, image } }) : $.model,
    LoadedTabPreview: ($, { id, page, image }) =>
      $.evolve({
        cachedPreviews: [
          { id, page, image },
          ...$.model.cachedPreviews.filter((one) => one.id !== id || one.page !== page),
        ].slice(0, 64),
      }),
    OpenedDesktopSection: ($, { section }) => $.evolve({ desktopSection: section }),
    ClosedDesktopSection: ($, { section }) =>
      $.model.desktopSection === section ? $.evolve({ desktopSection: null }) : $.model,
    OpenedPictureMenu: ($) => $.evolve({ pictureMenu: true }),
    ClosedPictureMenu: ($) => $.evolve({ pictureMenu: false }),
    ToggledPointers: ($) => $.run(StorePointers.make({ show: !$.props.pointers })),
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
        phonePanel: null,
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
    OpenedPhonePeople: ($) => $.evolve({ phonePanel: "people", hiddenOnPage: null }),
    ToggledPhoneTabs: ($) =>
      $.evolve({
        phonePanel: $.model.phonePanel === "tabs" ? null : "tabs",
        menuHeight: 0.5,
        cardSwipe: null,
        swipedTab: null,
        hiddenOnPage: null,
      }),
    ToggledPhoneOptions: ($) =>
      $.evolve({
        phonePanel: $.model.phonePanel === "options" ? null : "options",
        phonePath: [],
        phoneSurface: null,
        desktopSection: null,
        menuHeight: 0.5,
        hiddenOnPage: null,
      }),
    OpenedPhoneAddress: ($) =>
      $.evolve({ phonePanel: "address", hiddenOnPage: null }).run(
        HtmlCommand.focus(Field, () => Component.noop),
      ),
    ClosedPhonePanel: ($) => $.evolve({ phonePanel: null, desktopSection: null }),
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
      $.model.hiddenOnPage === null ? $.model : $.evolve({ hiddenOnPage: null, markGone: false }),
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
    Reported: ($, { note }) =>
      $.evolve({ note }).run(note === "" ? Command.interrupt(HideReport) : HideReport.make()),
    ClearedReport: ($) => $.evolve({ note: "" }),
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
    const action = (label: string, message: typeof Action.Type, disabled = false, icon?: UiIcon) =>
      h.button
        .attr(
          "class",
          buttonVariants({ variant: "ghost", size: icon === undefined ? "sm" : "icon-sm" }),
        )
        .attr("type", "button")
        .attr("aria-label", label)
        .attr("title", label)
        .disabled(disabled)
        .on("click", Message.Asked({ action: message }))
        .children(icon === undefined ? label : uiIcon(icon));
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
    const [phoneMember, ...otherMembers] = arrived.filter((member) => !member.you);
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
    const pictureControls = Menu(h, {
      props: {
        open: model.pictureMenu,
        sideOffset: 4,
        align: "end",
        items: [
          { value: "video", label: "Video", checked: props.picture === "video" },
          { value: "frames", label: "Frames", checked: props.picture === "frames" },
          { value: "tiles", label: "Tiles", checked: props.picture === "tiles" },
          ...(arrived.length === 0
            ? []
            : [
                {
                  value: "pointers",
                  label: "Show the others' pointers",
                  checked: props.pointers,
                },
              ]),
        ],
      },
      onEmit: {
        RequestedOpen: () => Message.OpenedPictureMenu(),
        RequestedClose: () => Message.ClosedPictureMenu(),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        Picked: ({ value }) => {
          switch (value) {
            case "pointers":
              return Message.ToggledPointers();
            case "video":
            case "frames":
            case "tiles":
              return asked(Action.ChangedPicture({ way: value }));
            default:
              return undefined;
          }
        },
      },
      view: (menu) =>
        h.div(
          menu
            .trigger({
              element: h.button
                .attr("type", "button")
                .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                .attr("aria-label", "Picture and viewport")
                .attr("title", "Picture and viewport")
                .attr("data-workbench-picture", ""),
            })
            .children(uiIcon("picture")),
          menu.positioner(h.div).children(
            menu
              .popup(
                h.div
                  .attr("class", popoverContentClassName)
                  .attr("data-slot", "dropdown-menu-content"),
              )
              .children(
                menu.radioGroup(h.div.attr("aria-label", "Picture transport")).children(
                  (["video", "frames", "tiles"] as const).map((value) =>
                    menu
                      .radioItem({
                        element: h.div.attr("class", "effect-picture-item"),
                        value,
                        closeOnClick: false,
                      })
                      .children(
                        value === "video" ? "Video" : value === "frames" ? "Frames" : "Tiles",
                        menu
                          .radioItemIndicator({
                            element: h.span.attr("aria-hidden", "true"),
                            value,
                          })
                          ?.children("✓"),
                      ),
                  ),
                ),
                arrived.length === 0
                  ? null
                  : menu
                      .checkboxItem({
                        element: h.div.attr("class", "effect-picture-item"),
                        value: "pointers",
                      })
                      .children(
                        "Show the others' pointers",
                        menu
                          .checkboxItemIndicator({
                            element: h.span.attr("aria-hidden", "true"),
                            value: "pointers",
                          })
                          ?.children("✓"),
                      ),
              ),
          ),
        ),
    });
    const sidebarButton = (phone: boolean) =>
      h.button
        .attr("type", "button")
        .attr("data-console-sidebar-trigger", "")
        .attr("aria-label", "Open the sidebar")
        .attr("class", buttonVariants({ variant: "ghost", size: phone ? "sm" : "icon-sm" }))
        .on("click", asked(Action.OpenedSidebar()))
        .children(uiIcon("sidebar"), phone ? "Open the sidebar" : null);
    type MenuRow = {
      readonly value: string;
      readonly label: string;
      readonly icon?: UiIcon;
      readonly disabled?: boolean;
      readonly checked?: boolean;
      readonly detail?: string;
      readonly message?: typeof Message.Type;
      readonly submenu?: typeof DesktopSection.Type;
    };
    const modeNames = { auto: "Auto", desktop: "Desktop", mobile: "Mobile" } as const;
    const modeNotes = {
      auto: "As on the device of whoever holds the tab.",
      desktop: "As a desktop's browser shows it.",
      mobile: "As a phone's browser shows it.",
    } as const;
    const submenus: Record<typeof DesktopSection.Type, readonly MenuRow[]> = {
      session: props.hostActions.map((item) => ({
        value: item.id,
        label: item.label,
        disabled: item.disabled,
        message: asked(Action.SelectedHostAction({ id: item.id })),
      })),
      pageMode: (["auto", "desktop", "mobile"] as const).map((mode) => ({
        value: mode,
        label: modeNames[mode],
        detail: modeNotes[mode],
        checked: current?.mode === mode,
        message: asked(Action.ChangedPageMode({ mode })),
      })),
      automation: (["instant", "fast", "slow"] as const).map((pace) => ({
        value: pace,
        label: pace === "fast" ? "Fast" : pace === "slow" ? "Slow" : "Instant",
        checked: props.pace === pace,
        message: asked(Action.ChangedPace({ pace })),
      })),
      appearance: WorkbenchTheme.literals.map((value) => ({
        value,
        label: value === "system" ? "As the system" : value === "light" ? "Light" : "Dark",
        checked: theme === value,
        message: Message.PickedTheme({ theme: value }),
      })),
    };
    const leaseRows: readonly MenuRow[] = !props.presence.visible
      ? []
      : !props.canGiveInput
        ? [{ value: "viewOnly", label: "View only", icon: "viewOnly", disabled: true }]
        : lease?._tag === "Request"
          ? [
              {
                value: "allow",
                label: `Allow ${lease.asker} the lease`,
                icon: "release",
                message: asked(Action.ChangedLease({ way: "allow" })),
              },
              {
                value: "keep",
                label: "Keep the lease",
                icon: "lease",
                message: asked(Action.ChangedLease({ way: "keep" })),
              },
            ]
          : lease?._tag === "Held"
            ? [
                {
                  value: "request",
                  label:
                    lease.asked === "you"
                      ? `Asked ${lease.holder} for the lease`
                      : lease.takes
                        ? `Take the lease from ${lease.holder}`
                        : `Ask ${lease.holder} for the lease`,
                  icon: "lease",
                  disabled: lease.asked === "you" || (lease.asked === "other" && !lease.takes),
                  message: asked(Action.ChangedLease({ way: "take" })),
                },
              ]
            : [
                {
                  value: "lease",
                  label: props.presence.holdsWatched ? "Release the lease" : "Take the lease",
                  icon: props.presence.holdsWatched ? "release" : "lease",
                  disabled: current === undefined,
                  message: asked(
                    Action.ChangedLease({ way: props.presence.holdsWatched ? "release" : "take" }),
                  ),
                },
              ];
    const desktopGroups: ReadonlyArray<{ id: string; items: readonly MenuRow[] }> = [
      {
        id: "session-actions",
        items: [
          ...(submenus.session.length === 0
            ? []
            : [{ value: "session", label: "Session", icon: "tabs", submenu: "session" } as const]),
          ...(props.canRename
            ? [{ value: "name", label: "Your name", message: asked(Action.OpenedNameEditor()) }]
            : []),
        ],
      },
      { id: "lease", items: leaseRows },
      {
        id: "clipboard",
        items: [
          ...(props.canCopy
            ? [
                {
                  value: "copy",
                  label: "Copy from the session",
                  icon: "copy",
                  disabled: !props.canGiveInput,
                  message: asked(Action.Copied()),
                } as const,
              ]
            : []),
          ...(props.canPaste
            ? [
                {
                  value: "paste",
                  label: "Paste into the session",
                  icon: "paste",
                  disabled: !props.canGiveInput,
                  message: asked(Action.Pasted()),
                } as const,
              ]
            : []),
          {
            value: "selectAll",
            label: "Select all",
            icon: "selectText",
            disabled: !props.canGiveInput,
            message: asked(Action.SelectedAll()),
          },
          {
            value: "type",
            label: "Type into the session",
            icon: "keyboard",
            disabled: !props.canGiveInput,
            message: asked(Action.OpenedKeyboard()),
          },
        ],
      },
      {
        id: "tab",
        items: [
          ...(props.showSound
            ? [
                {
                  value: "mute",
                  label: current?.muted ? "Unmute the tab" : "Mute the tab",
                  icon: current?.muted ? "sound" : "muted",
                  disabled: current === undefined,
                  message:
                    current === undefined
                      ? undefined
                      : asked(Action.MutedTab({ tab: current.id, muted: !current.muted })),
                } satisfies MenuRow,
              ]
            : []),
          {
            value: "pageMode",
            label: "Page mode",
            icon: current?.mobile ? "phone" : "picture",
            disabled: !navigates,
            submenu: "pageMode",
            detail:
              current === undefined
                ? undefined
                : current.mode === "auto"
                  ? `Auto · ${current.mobile ? "mobile" : "desktop"}`
                  : modeNames[current.mode],
          },
          ...(props.canInspect && inspector === undefined
            ? [
                {
                  value: "devtools",
                  label: "DevTools",
                  icon: "devtools",
                  disabled: current === undefined,
                  message: Message.ToggleInspector(),
                } as const,
              ]
            : []),
          {
            value: "copyUrl",
            label: "Copy the tab's URL",
            icon: "link",
            disabled: current === undefined,
            message:
              current === undefined ? undefined : asked(Action.CopiedUrl({ url: current.url })),
          },
        ],
      },
      {
        id: "session",
        items: [
          ...(props.pace === null
            ? []
            : [
                {
                  value: "automation",
                  label: "Automation pace",
                  icon: "pace",
                  submenu: "automation",
                } as const,
              ]),
          { value: "appearance", label: "Appearance", icon: "appearance", submenu: "appearance" },
          ...(props.connection === "closed"
            ? [
                {
                  value: "reconnect",
                  label: "Reconnect",
                  icon: "reconnect",
                  message: asked(Action.Reconnected()),
                } as const,
              ]
            : []),
        ],
      },
    ];
    const desktopItems = desktopGroups.flatMap((group) =>
      group.items.map((row) => ({ ...row, group: group.id })),
    );
    const menuRow = (item: MenuRow) =>
      h.div
        .attr("class", "effect-browser-menu-item")
        .children(
          item.icon === undefined ? null : uiIcon(item.icon),
          h.span(item.label),
          item.detail === undefined ? null : h.small(item.detail),
          item.submenu === undefined ? null : uiIcon("next", 14),
          item.checked ? h.span.attr("aria-hidden", "true").children("✓") : null,
        );
    const closingEvents = {
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
    };
    const browserMenu = () =>
      Menu(h, {
        props: {
          open: phonePanel === "options",
          align: "end",
          sideOffset: 4,
          collisionAvoidance: { side: "none", align: "shift" },
          items: desktopItems.map(({ value, label, disabled, group }) => ({
            value,
            label,
            disabled,
            group,
          })),
        },
        onEmit: {
          ...closingEvents,
          RequestedOpen: () => Message.ToggledPhoneOptions(),
          RequestedClose: () => Message.ClosedPhonePanel(),
          Picked: ({ value }) => desktopItems.find((one) => one.value === value)?.message,
        },
        view: (menu) =>
          h.div.children(
            menu
              .trigger({
                element: h.button
                  .attr("type", "button")
                  .attr("class", buttonVariants({ variant: "ghost", size: "icon-sm" }))
                  .attr("aria-label", "Browser menu")
                  .attr("title", "Browser menu")
                  .attr("data-workbench-menu", ""),
              })
              .children(uiIcon("browserMenu")),
            menu.positioner(h.div).children(
              menu
                .popup(
                  h.div
                    .attr("class", `effect-browser-menu ${popoverContentClassName}`)
                    .attr("data-slot", "dropdown-menu-content"),
                )
                .children(
                  desktopGroups
                    .filter((group) => group.items.length > 0)
                    .map((group) =>
                      menu
                        .group({
                          element: h.div.attr("data-workbench-menu-group", group.id),
                          group: group.id,
                        })
                        .children(
                          group.items.map((item) => {
                            const part = menuRow(item)
                              .attr(
                                "data-console-guest-rename",
                                item.value === "name" ? "" : undefined,
                              )
                              .attr(
                                "data-console-session-submenu",
                                item.submenu === "session" ? "" : undefined,
                              )
                              .attr(
                                "data-workbench-page-mode",
                                item.submenu === "pageMode" ? current?.mode : undefined,
                              );
                            const section = item.submenu;
                            if (section === undefined)
                              return menu.item({
                                element: part,
                                value: item.value,
                                closeOnClick: false,
                              });
                            const rows = submenus[section];
                            return Menu(h, {
                              key: section,
                              props: {
                                open: model.desktopSection === section,
                                parentItem: item.value,
                                items: rows.map(({ value, label, disabled, checked }) => ({
                                  value,
                                  label,
                                  disabled,
                                  checked,
                                })),
                              },
                              onEmit: {
                                ...closingEvents,
                                RequestedOpen: () => Message.OpenedDesktopSection({ section }),
                                RequestedClose: () => Message.ClosedDesktopSection({ section }),
                                Picked: ({ value }) =>
                                  rows.find((one) => one.value === value)?.message,
                              },
                              view: (child) =>
                                h.div.attr("class", "effect-submenu-host").children(
                                  menu.item({
                                    element: child.submenuTrigger(part),
                                    value: item.value,
                                    closeOnClick: false,
                                  }),
                                  child.positioner(h.div).children(
                                    child
                                      .popup(
                                        h.div
                                          .attr(
                                            "class",
                                            `effect-browser-menu ${popoverContentClassName}`,
                                          )
                                          .attr("data-slot", "dropdown-menu-content"),
                                      )
                                      .children(
                                        rows.map((one) => {
                                          const element = menuRow(one).attr(
                                            "data-page-mode",
                                            section === "pageMode" ? one.value : undefined,
                                          );
                                          return one.checked === undefined
                                            ? child.item({
                                                element,
                                                value: one.value,
                                                closeOnClick: false,
                                              })
                                            : child.radioItem({
                                                element,
                                                value: one.value,
                                                closeOnClick: false,
                                              });
                                        }),
                                      ),
                                  ),
                                ),
                            });
                          }),
                        ),
                    ),
                ),
            ),
          ),
      });
    const phoneTitles = {
      session: "Session",
      pageMode: "Page mode",
      clipboard: "Clipboard",
      automation: "Automation pace",
      appearance: "Appearance",
      view: "View",
      picture: "Picture and viewport",
    } as const;
    const phoneSection = model.phonePath.at(-1);
    const phoneRow = (
      label: string,
      icon: UiIcon,
      message: typeof Message.Type,
      disabled = false,
    ) =>
      h.button
        .attr("type", "button")
        .attr("class", "effect-phone-menu-row")
        .attr("role", "menuitem")
        .attr("data-disabled", disabled ? "" : undefined)
        .disabled(disabled)
        .on("click", message)
        .children(uiIcon(icon), h.span(label));
    const phoneLink = (section: typeof PhoneSection.Type, icon: UiIcon) =>
      phoneRow(phoneTitles[section], icon, Message.OpenedPhoneSection({ section }))
        .attr("data-phone-menu-page", section)
        .attr("data-console-session-submenu", section === "session" ? "" : undefined)
        .attr("data-workbench-page-mode", section === "pageMode" ? current?.mode : undefined)
        .children(uiIcon("next", 14));
    const phoneItem = (item: MenuRow) =>
      h.button
        .attr("type", "button")
        .attr("class", "effect-phone-menu-row")
        .attr("role", item.checked === undefined ? "menuitem" : "menuitemradio")
        .attr(
          "aria-checked",
          item.checked === undefined ? undefined : item.checked ? "true" : "false",
        )
        .attr("data-disabled", item.disabled ? "" : undefined)
        .disabled(item.disabled === true)
        .on("click", () => item.message)
        .children(
          item.icon === undefined ? null : uiIcon(item.icon),
          h.span(item.label),
          item.detail === undefined ? null : h.small(item.detail),
          item.checked ? h.span.attr("aria-hidden", "true").children("✓") : null,
        );
    const phoneQuick = (
      label: string,
      icon: UiIcon,
      action: typeof Action.Type,
      mark: string,
      disabled: boolean,
    ) => phoneRow(label, icon, asked(action), disabled).attr(mark, "");
    const phoneMenu = () =>
      h.div
        .attr("class", "effect-phone-options")
        .attr("role", "menu")
        .attr("data-workbench-phone-menu", "")
        .attr("data-slot", "dropdown-menu-content")
        .children(
          phoneSection === undefined
            ? [
                h.div
                  .attr("class", "effect-phone-menu-actions")
                  .children(
                    leaseRows.map(phoneItem),
                    phoneRow(
                      "Type into the session",
                      "keyboard",
                      asked(Action.OpenedKeyboard()),
                      !props.canGiveInput,
                    ).attr("data-workbench-keyboard", ""),
                    props.showClipboard ? phoneLink("clipboard", "paste") : null,
                    arrived.length < 2 && !model.drawing
                      ? null
                      : phoneRow(
                          model.drawing ? "Stop drawing" : "Draw",
                          "draw",
                          model.drawing ? Message.StoppedDrawing() : Message.ToggledDrawing(),
                        ),
                    phoneLink("pageMode", current?.mobile ? "phone" : "picture").disabled(
                      !navigates,
                    ),
                    props.showFiles
                      ? phoneRow("Files", "files", Message.OpenedPhoneFiles()).attr(
                          "data-session-files-button",
                          "",
                        )
                      : null,
                    props.showRecordings
                      ? phoneRow("Recording", "record", Message.OpenedPhoneRecordings()).attr(
                          "data-phone-menu-page",
                          "recording",
                        )
                      : null,
                    submenus.session.length === 0 ? null : phoneLink("session", "tabs"),
                    props.pace === null ? null : phoneLink("automation", "pace"),
                    phoneLink("view", "viewOnly"),
                    props.canRename
                      ? phoneRow("Your name", "sidebar", asked(Action.OpenedNameEditor())).attr(
                          "data-console-guest-rename",
                          "",
                        )
                      : null,
                    props.sidebar
                      ? phoneRow("Open the sidebar", "sidebar", asked(Action.OpenedSidebar())).attr(
                          "data-console-sidebar-trigger",
                          "",
                        )
                      : null,
                  ),
                h.div
                  .attr("class", "effect-phone-menu-quick")
                  .children(
                    props.showNavigation
                      ? [
                          phoneQuick(
                            "Forward",
                            "forward",
                            Action.WentAlong({ along: "forward" }),
                            "data-phone-menu-forward",
                            !navigates || !current?.forward,
                          ),
                          phoneQuick(
                            "Reload",
                            "reload",
                            Action.WentAlong({ along: "reload" }),
                            "data-phone-menu-reload",
                            !navigates,
                          ),
                        ]
                      : null,
                    current === undefined
                      ? null
                      : phoneQuick(
                          "Copy URL",
                          "link",
                          Action.CopiedUrl({ url: current.url }),
                          "data-phone-menu-copy-url",
                          false,
                        ),
                    props.showTabs
                      ? phoneQuick(
                          "New tab",
                          "newTab",
                          Action.OpenedTab(),
                          "data-phone-menu-new-tab",
                          !props.canNavigate,
                        )
                      : null,
                  ),
              ]
            : h.section
                .attr("data-menu-sheet-page", phoneTitles[phoneSection])
                .attr("class", "effect-phone-menu-page")
                .children(
                  h.header.children(
                    h.button
                      .attr("type", "button")
                      .attr("aria-label", "Back")
                      .attr("data-menu-sheet-back", "")
                      .attr("class", buttonVariants({ variant: "ghost", size: "icon-sm" }))
                      .on("click", Message.LeftPhoneSection())
                      .children(uiIcon("back")),
                    h.h3(phoneTitles[phoneSection]),
                  ),
                  phoneSection === "view"
                    ? [phoneLink("picture", "picture"), phoneLink("appearance", "appearance")]
                    : phoneSection === "picture"
                      ? [
                          phoneRow(
                            "Fit viewport",
                            "picture",
                            asked(Action.FittedPicture()),
                            !navigates || props.fit,
                          ),
                          phoneRow(
                            "WebRTC",
                            "picture",
                            asked(Action.ChangedPicture({ way: "video" })),
                            props.picture === "video",
                          ),
                          phoneRow(
                            "Frames",
                            "picture",
                            asked(Action.ChangedPicture({ way: "frames" })),
                            props.picture === "frames",
                          ),
                          phoneRow(
                            "Tiles",
                            "picture",
                            asked(Action.ChangedPicture({ way: "tiles" })),
                            props.picture === "tiles",
                          ),
                        ]
                      : phoneSection === "clipboard"
                        ? (
                            desktopGroups.find((group) => group.id === "clipboard")?.items ?? []
                          ).map(phoneItem)
                        : submenus[phoneSection].map(phoneItem),
                ),
        );
    const tabDrawer = () =>
      Drawer(h, {
        key: "phone-tabs",
        props: {
          open: phonePanel === "tabs",
          swipeDirection: model.phoneWide ? "right" : "down",
          snapPoints: model.phoneWide ? undefined : [0.5, 1],
          snapPoint: model.phoneWide ? null : model.menuHeight,
        },
        onEmit: {
          RequestedOpen: () => Message.ToggledPhoneTabs(),
          RequestedClose: () => Message.ClosedPhonePanel(),
          Settled: () => undefined,
          Snapped: ({ snapPoint }) =>
            snapPoint === 0.5 || snapPoint === 1
              ? Message.SnappedMenu({ height: snapPoint })
              : undefined,
        },
        view: (drawer) =>
          h.div.children(
            drawer
              .trigger(
                h.button
                  .attr("type", "button")
                  .attr("class", buttonVariants({ variant: "ghost", size: "icon-sm" }))
                  .attr("aria-label", `Tabs: ${props.tabs.length}`)
                  .attr("data-workbench-tabs", ""),
              )
              .children(
                h.span.attr("class", "effect-phone-tab-count").children(String(props.tabs.length)),
              ),
            drawer.portal(h.div)?.children(
              drawer.backdrop(h.div.attr("class", "effect-phone-drawer-backdrop")),
              drawer.viewport(h.div.attr("class", "effect-phone-drawer-viewport")).children(
                drawer
                  .popup(
                    h.div
                      .attr("class", "effect-phone-drawer")
                      .attr("data-side", model.phoneWide ? "right" : "bottom")
                      .attr(
                        "data-height",
                        model.phoneWide || model.menuHeight === 1 ? "full" : "part",
                      )
                      .attr("data-workbench-tab-switcher", ""),
                  )
                  .children(
                    model.phoneWide
                      ? null
                      : h.div
                          .attr("class", "effect-phone-drawer-grip")
                          .children(
                            drawer
                              .snapTrigger(h.button.attr("type", "button"))
                              .attr("aria-label", "Resize tab switcher"),
                          ),
                    h.header.attr("class", "effect-tab-drawer-title").children(
                      drawer
                        .title(h.h2)
                        .children(props.tabs.length === 1 ? "1 tab" : `${props.tabs.length} tabs`),
                      h.button
                        .attr("type", "button")
                        .attr("class", buttonVariants({ variant: "secondary" }))
                        .attr("data-tab-switcher-new", "")
                        .disabled(!props.canNavigate)
                        .on("click", asked(Action.OpenedTab()))
                        .children(uiIcon("newTab"), "New tab"),
                    ),
                    drawer
                      .content(
                        h.div
                          .attr("class", "effect-phone-drawer-content effect-tab-cards")
                          .attr("role", "list"),
                      )
                      .children(
                        props.tabs.map((tab) =>
                          h.div
                            .key(String(tab.id))
                            .attr("class", "effect-tab-card")
                            .attr("role", "listitem")
                            .attr("data-tab-card", String(tab.id))
                            .attr("data-active", tab.id === props.selected ? "" : undefined)
                            .attr("data-swipe-ignore", "x")
                            .on("pointerdown", ({ pointerId, pointerType, x, y }) =>
                              pointerType === "touch" && props.canNavigate
                                ? Message.StartedCardSwipe({
                                    tab: tab.id,
                                    pointer: pointerId,
                                    x,
                                    y,
                                  })
                                : undefined,
                            )
                            .on("pointerup", ({ pointerId, x, y }) => {
                              const started = model.cardSwipe;
                              return started?.pointer === pointerId &&
                                started.tab === tab.id &&
                                Math.abs(started.x - x) > 48 &&
                                Math.abs(started.x - x) > Math.abs(started.y - y)
                                ? Message.SwipedCard({ tab: tab.id })
                                : Message.EndedCardSwipe();
                            })
                            .on("pointercancel", Message.EndedCardSwipe())
                            .children(
                              h.button
                                .attr("type", "button")
                                .attr("aria-label", `Switch to ${tabTitle(tab)}`)
                                .attr(
                                  "aria-current",
                                  tab.id === props.selected ? "true" : undefined,
                                )
                                .attr("class", "effect-tab-card-select")
                                .on("click", () =>
                                  model.swipedTab === tab.id
                                    ? undefined
                                    : asked(Action.SelectedTab({ tab: tab.id })),
                                ),
                              h.div.attr("class", "effect-tab-card-head").children(
                                tab.icon === null
                                  ? uiIcon("website", 14)
                                  : h.img
                                      .attr("class", "effect-tab-card-favicon")
                                      .attr("src", tab.icon)
                                      .attr("alt", ""),
                                h.span(tabTitle(tab)),
                                h.button
                                  .attr("type", "button")
                                  .attr(
                                    "class",
                                    buttonVariants({
                                      variant: "ghost",
                                      size: "icon-sm",
                                      className: "effect-tab-card-close",
                                    }),
                                  )
                                  .attr("aria-label", `Close ${tabTitle(tab)}`)
                                  .attr("data-tab-card-close", "")
                                  .disabled(!props.canNavigate)
                                  .on("click", asked(Action.ClosedTab({ tab: tab.id })))
                                  .children(uiIcon("close")),
                              ),
                              h.img
                                .attr("data-tab-card-picture", "")
                                .attr("class", "effect-tab-card-picture")
                                .attr("src", tab.cardPicture)
                                .attr("loading", "lazy")
                                .attr("alt", ""),
                              h.div
                                .attr("class", "effect-tab-card-foot")
                                .children(
                                  tab.mobile ? uiIcon("phone", 12) : null,
                                  h.span(siteName(tab.url)),
                                ),
                            ),
                        ),
                      ),
                  ),
              ),
            ),
          ),
      });
    const previewed = props.tabs.find(
      (tab) => tab.id === model.previewTab && tab.id !== props.selected,
    );
    const cached = model.cachedPreviews.find(
      (image) => image.id === previewed?.id && image.page === previewed.url,
    );
    const fresh =
      model.preview?.id === previewed?.id && model.preview?.page === previewed?.url
        ? model.preview
        : null;
    const tabs = PreviewCard(h, {
      props: {
        open: previewed !== undefined && !props.phone,
        anchor: previewed === undefined ? undefined : triggerForTab(previewed),
        align: "start",
        sideOffset: 8,
        collisionPadding: 16,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.ClosedTabPreview(),
        Settled: () => undefined,
      },
      view: (card) =>
        h.div
          .attr("class", "effect-tabs")
          .attr("data-browser-tab-strip", "")
          .attr("role", "tablist")
          .attr("aria-label", "Browser tabs")
          .children(
            props.tabs.map((tab, index) => {
              const moving = props.canNavigate && !props.phone && props.tabs.length > 1;
              const transfer = "application/x-aperture-tab";
              const row = h.div
                .key(String(tab.id))
                .attr("id", triggerForTab(tab))
                .attr("class", "effect-tab")
                .attr("data-browser-tab", "")
                .attr("data-active", tab.id === props.selected ? "" : undefined)
                .attr("data-tab", String(tab.id))
                .on("pointerenter", ({ pointerType }) =>
                  props.phone ||
                  model.tabMenu !== null ||
                  pointerType === "touch" ||
                  tab.id === props.selected
                    ? undefined
                    : Message.OpenedTabPreview({ id: tab.id }),
                )
                .on("pointerleave", Message.LeftTabPreview())
                .children(
                  h.button
                    .attr("type", "button")
                    .attr("class", "effect-tab-label")
                    .attr("role", "tab")
                    .attr("aria-selected", tab.id === props.selected ? "true" : "false")
                    .disabled(props.connection !== "open")
                    .on("click", asked(Action.SelectedTab({ tab: tab.id })))
                    .children(
                      tab.icon === null || model.failedIcons.includes(tab.icon)
                        ? uiIcon("website", 14)
                        : h.img
                            .attr("src", tab.icon)
                            .attr("alt", "")
                            .on("error", Message.FailedFavicon({ source: tab.icon })),
                      tab.asksForFiles
                        ? h.span
                            .attr("aria-label", "Asks for files")
                            .attr("class", "effect-tab-attachment")
                            .children(uiIcon("attachment", 14))
                        : null,
                      h.span(tabTitle(tab)),
                    ),
                  props.showSound && (tab.sounds || tab.muted)
                    ? h.button
                        .attr("type", "button")
                        .attr(
                          "class",
                          buttonVariants({
                            variant: "ghost",
                            size: "icon-xs",
                            className: "effect-tab-sound",
                          }),
                        )
                        .attr("data-browser-tab-sound", tab.muted ? "muted" : "sounds")
                        .attr("aria-label", tab.muted ? "Unmute tab" : "Mute tab")
                        .attr("aria-pressed", tab.muted ? "true" : "false")
                        .on("click", asked(Action.MutedTab({ tab: tab.id, muted: !tab.muted })))
                        .children(uiIcon(tab.muted ? "muted" : "sound", 12))
                    : null,
                  h.button
                    .attr("type", "button")
                    .attr(
                      "class",
                      buttonVariants({
                        variant: "ghost",
                        size: "icon-xs",
                        className: "effect-close-tab",
                      }),
                    )
                    .attr("data-workbench-tab-close", String(tab.id))
                    .attr("aria-label", "Close tab")
                    .disabled(!props.canNavigate)
                    .on("click", asked(Action.ClosedTab({ tab: tab.id })))
                    .children(uiIcon("close", 12)),
                )
                .dropTarget({ accepts: moving ? [transfer] : [], dropEffect: "move" })
                .on("drop", ({ data, x, width }) => {
                  const picked = props.tabs.find((one) => String(one.id) === data[transfer]);
                  if (picked === undefined || picked.id === tab.id) return undefined;
                  const other = props.tabs.filter((one) => one.id !== picked.id);
                  const index = other.findIndex((one) => one.id === tab.id);
                  const before = x < width / 2 ? tab.id : (other[index + 1]?.id ?? null);
                  return asked(Action.MovedTab({ tab: picked.id, before }));
                });
              const dragRow = moving
                ? row
                    .draggable({ [transfer]: String(tab.id) }, { effectAllowed: "move" })
                    .on("dragstart", Message.ClosedTabPreview())
                : row;
              if (props.phone) return row;
              const others = props.tabs.filter((one) => one.id !== tab.id).map((one) => one.id);
              const right = props.tabs.slice(index + 1).map((one) => one.id);
              const choices = [
                {
                  value: "reload",
                  label: "Reload",
                  disabled: !props.canNavigate || tab.id !== props.selected,
                  action: Action.WentAlong({ along: "reload" }),
                },
                {
                  value: "duplicate",
                  label: "Duplicate",
                  disabled: !props.canNavigate || tab.url === "",
                  action: Action.DuplicatedTab({ tab: tab.id, url: tab.url }),
                },
                {
                  value: "copy",
                  label: "Copy URL",
                  disabled: false,
                  action: Action.CopiedUrl({ url: tab.url || "about:blank" }),
                },
                ...(props.showSound
                  ? [
                      {
                        value: "mute",
                        label: tab.muted ? "Unmute" : "Mute",
                        disabled: false,
                        action: Action.MutedTab({ tab: tab.id, muted: !tab.muted }),
                      },
                    ]
                  : []),
                {
                  value: "close",
                  label: "Close",
                  disabled: !props.canNavigate,
                  action: Action.ClosedTab({ tab: tab.id }),
                },
                {
                  value: "closeOthers",
                  label: "Close other tabs",
                  disabled: !props.canNavigate || others.length === 0,
                  action: Action.ClosedTabs({ tabs: others }),
                },
                {
                  value: "closeRight",
                  label: "Close tabs to the right",
                  disabled: !props.canNavigate || right.length === 0,
                  action: Action.ClosedTabs({ tabs: right }),
                },
              ];
              return ContextMenu(h, {
                key: String(tab.id),
                props: {
                  open: model.tabMenu === tab.id,
                  items: choices.map(({ value, disabled, label }) => ({ value, disabled, label })),
                },
                onEmit: {
                  RequestedOpen: () => Message.OpenedTabMenu({ tab: tab.id }),
                  RequestedClose: () => Message.ClosedTabMenu(),
                  Picked: ({ value }) => {
                    const choice = choices.find((one) => one.value === value);
                    return choice === undefined || choice.disabled
                      ? undefined
                      : asked(choice.action);
                  },
                  Highlighted: () => undefined,
                  Settled: () => undefined,
                },
                view: (menu) =>
                  h.div.attr("class", "effect-tab-menu-host").children(
                    menu.trigger(dragRow),
                    menu.positioner(h.div).children(
                      menu
                        .popup(
                          h.div
                            .attr("class", popoverContentClassName)
                            .attr("data-slot", "context-menu-content"),
                        )
                        .children(
                          choices.map((choice) =>
                            menu
                              .item({
                                element: h.div.attr("class", "effect-picture-item"),
                                value: choice.value,
                                closeOnClick: false,
                              })
                              .children(choice.label),
                          ),
                        ),
                    ),
                  ),
              });
            }),
            previewed === undefined
              ? null
              : card.portal(h.div)?.children(
                  card.positioner(h.div.attr("class", "effect-tab-preview-positioner")).children(
                    card
                      .popup(
                        h.div
                          .attr("class", `effect-tab-preview ${popoverContentClassName}`)
                          .attr("data-browser-tab-preview", ""),
                      )
                      .children(
                        h.div
                          .attr("class", "effect-tab-preview-picture")
                          .attr(
                            "style",
                            cached === undefined
                              ? undefined
                              : `background-image:url("${cached.image}")`,
                          )
                          .children(
                            fresh === null
                              ? null
                              : h.img
                                  .key(fresh.image)
                                  .attr("src", fresh.image)
                                  .attr("alt", "")
                                  .attr(
                                    "data-loaded",
                                    cached?.image === fresh.image ? "" : undefined,
                                  )
                                  .on("load", Message.LoadedTabPreview(fresh)),
                          ),
                        h.span
                          .attr("class", "aperture:truncate aperture:text-xs aperture:font-medium")
                          .children(tabTitle(previewed)),
                        h.span
                          .attr(
                            "class",
                            "aperture:truncate aperture:font-mono aperture:text-xs aperture:text-muted-foreground",
                          )
                          .children(previewed.url || "about:blank"),
                      ),
                  ),
                ),
          ),
    });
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
      .attr("data-lay", props.phone ? (model.phoneWide ? "right" : "foot") : undefined)
      .attr(
        "data-bar",
        props.phone ? (barHidden ? (model.markGone ? "gone" : "away") : "shown") : undefined,
      )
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
                props.showTabs && !props.phone ? tabs : null,
                action("New tab", Action.OpenedTab(), !props.canNavigate, "newTab"),
                props.phone ? phoneButton("Close tabs", Message.ClosedPhonePanel(), "Done") : null,
                members,
              ),
            h.div
              .attr("class", "effect-toolbar")
              .attr("data-workbench-toolbar", props.phone ? undefined : "")
              .attr("data-workbench-phone-pill", props.phone ? "" : undefined)
              .attr("data-workbench-phone-bar", props.phone ? "" : undefined)
              .attr(
                "data-rail",
                props.phone && model.phoneWide && phonePanel !== "address" ? "right" : undefined,
              )
              .attr("inert", barHidden ? "" : undefined)
              .on("pointerdown", ({ pointerId, pointerType, x, y }) =>
                props.phone && phonePanel === null && pointerType === "touch"
                  ? Message.StartedBarSwipe({
                      pointer: pointerId,
                      at: model.phoneWide ? x : y,
                      mark: false,
                    })
                  : undefined,
              )
              .on("pointerup", ({ pointerId, x, y }) =>
                props.phone
                  ? Message.FinishedBarSwipe({ pointer: pointerId, at: model.phoneWide ? x : y })
                  : undefined,
              )
              .on("pointercancel", Message.CancelledBarSwipe())
              .children(
                props.showSlots ? h.slot.attr("name", "toolbar-start") : null,
                !props.showNavigation
                  ? null
                  : action(
                      "Back",
                      Action.WentAlong({ along: "back" }),
                      !navigates || !current?.back,
                      "back",
                    ),
                props.phone || !props.showNavigation
                  ? null
                  : action(
                      "Forward",
                      Action.WentAlong({ along: "forward" }),
                      !navigates || !current?.forward,
                      "forward",
                    ),
                props.phone || !props.showNavigation
                  ? null
                  : action("Reload", Action.WentAlong({ along: "reload" }), !navigates, "reload"),

                props.phone && props.showAddress && phonePanel !== "address"
                  ? h.button
                      .attr("type", "button")
                      .attr("aria-label", "Address")
                      .attr("class", "effect-phone-address-button")
                      .attr("data-workbench-address-button", "")
                      .disabled(!navigates)
                      .on("click", Message.OpenedPhoneAddress())
                      .children(
                        model.phoneWide
                          ? uiIcon("search")
                          : h.span(
                              current === undefined
                                ? "Search or type an address"
                                : siteName(current.url),
                            ),
                      )
                  : null,
                !props.showAddress
                  ? null
                  : h.input
                      .ref(Field)
                      .attr("class", inputClassName)
                      .attr("data-workbench-address", "")
                      .attr("aria-label", "Address")
                      .attr("placeholder", "URL")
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
                !props.phone && props.showFiles && props.showMenus ? h.children.files() : null,
                (props.phone || arrived.length < 2) && !model.drawing
                  ? null
                  : h.button
                      .attr("type", "button")
                      .attr(
                        "class",
                        buttonVariants({
                          variant: model.drawing ? "secondary" : "ghost",
                          size: "icon-sm",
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
                      .children(uiIcon("draw")),
                props.phone ? null : h.children.recordings?.(),
                !props.phone && props.showMenus ? pictureControls : null,

                props.phone
                  ? phoneMember === undefined
                    ? null
                    : h.button
                        .attr("type", "button")
                        .attr("data-session-presence", "")
                        .attr("aria-label", `${arrived.length} people in the session`)
                        .attr("class", "effect-phone-member-button")
                        .on("click", Message.OpenedPhonePeople())
                        .children(
                          h.span
                            .attr("class", "effect-member")
                            .attr("style", `--member-color:${phoneMember.color}`)
                            .attr("data-holds", phoneMember.holds ? "" : undefined)
                            .children(
                              phoneMember.label === "Automation"
                                ? uiIcon("automation", 14)
                                : phoneMember.initials,
                            ),
                          otherMembers.length === 0 ? null : h.span(`+${otherMembers.length}`),
                        )
                  : props.showTabs
                    ? null
                    : members,
                props.phone && props.showTabs ? tabDrawer() : null,
                !props.showMenus
                  ? null
                  : props.phone
                    ? Drawer(h, {
                        props: {
                          open: phonePanel === "options",
                          swipeDirection: model.phoneWide ? "right" : "down",
                          snapPoints: model.phoneWide ? undefined : [0.5, 1],
                          snapPoint: model.phoneWide ? null : model.menuHeight,
                        },
                        onEmit: {
                          RequestedOpen: () => Message.ToggledPhoneOptions(),
                          RequestedClose: () => Message.ClosedPhonePanel(),
                          Settled: () => undefined,
                          Snapped: ({ snapPoint }) =>
                            snapPoint === 0.5 || snapPoint === 1
                              ? Message.SnappedMenu({ height: snapPoint })
                              : undefined,
                        },
                        view: (drawer) =>
                          h.div(
                            drawer
                              .trigger(
                                h.button
                                  .attr("type", "button")
                                  .attr(
                                    "class",
                                    buttonVariants({
                                      variant: "ghost",
                                      size: "sm",
                                      className: "effect-phone-button",
                                    }),
                                  )
                                  .attr("id", "workbench-phone-options-trigger")
                                  .attr("aria-label", "Menu")
                                  .attr("title", "Menu")
                                  .attr("data-workbench-menu", ""),
                              )
                              .children(uiIcon(props.phone ? "phoneMenu" : "browserMenu")),
                            drawer.portal(h.div)?.children(
                              drawer.backdrop(h.div.attr("class", "effect-phone-drawer-backdrop")),
                              drawer
                                .viewport(h.div.attr("class", "effect-phone-drawer-viewport"))
                                .children(
                                  drawer
                                    .popup(
                                      h.div
                                        .attr("class", "effect-phone-drawer")
                                        .attr("data-menu-sheet", "")
                                        .attr("data-side", model.phoneWide ? "right" : "bottom")
                                        .attr(
                                          "data-height",
                                          model.phoneWide || model.menuHeight === 1
                                            ? "full"
                                            : "part",
                                        ),
                                    )
                                    .children(
                                      drawer
                                        .title(h.h2.attr("class", "aperture:sr-only"))
                                        .children("Workbench options"),
                                      model.phoneWide
                                        ? null
                                        : h.div
                                            .attr("class", "effect-phone-drawer-grip")
                                            .attr("data-slot", "dropdown-menu-sheet-grip")
                                            .children(
                                              drawer
                                                .snapTrigger(h.button.attr("type", "button"))
                                                .attr("aria-label", "Resize options"),
                                            ),
                                      drawer
                                        .content(h.div.attr("class", "effect-phone-drawer-content"))
                                        .children(phoneMenu()),
                                    ),
                                ),
                            ),
                          ),
                      })
                    : browserMenu(),
                inspector === undefined
                  ? null
                  : h.details.attr("class", "effect-options").children(
                      h.summary
                        .attr("class", buttonVariants({ variant: "secondary", size: "sm" }))
                        .attr("data-workbench-devtools", "")
                        .attr("aria-label", "DevTools")
                        .attr("title", "DevTools")
                        .children(uiIcon("devtools")),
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
        props.phone && props.showFiles && props.showMenus ? h.children.files() : null,
        props.phone ? h.children.recordings?.() : null,
        props.phone
          ? Drawer(h, {
              key: "people",
              props: {
                open: phonePanel === "people",
                swipeDirection: model.phoneWide ? "right" : "down",
              },
              onEmit: {
                RequestedOpen: () => Message.OpenedPhonePeople(),
                RequestedClose: () => Message.ClosedPhonePanel(),
                Snapped: () => undefined,
                Settled: () => undefined,
              },
              view: (drawer) =>
                h.div.children(
                  drawer.portal(h.div)?.children(
                    drawer.backdrop(h.div.attr("class", "effect-phone-drawer-backdrop")),
                    drawer.viewport(h.div.attr("class", "effect-phone-drawer-viewport")).children(
                      drawer
                        .popup(
                          h.div
                            .attr("class", "effect-phone-drawer effect-phone-people")
                            .attr("data-side", model.phoneWide ? "right" : "bottom"),
                        )
                        .children(
                          drawer
                            .title(h.h2.attr("class", "effect-tab-drawer-title"))
                            .children("People in the session"),
                          drawer
                            .content(h.div.attr("class", "effect-phone-drawer-content"))
                            .children(
                              arrived.map((member) =>
                                h.div
                                  .key(String(member.id))
                                  .attr("class", "effect-phone-menu-row")
                                  .children(member.label, member.you ? h.small("You") : null),
                              ),
                            ),
                        ),
                    ),
                  ),
                ),
            })
          : null,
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
                        props.pointers
                          ? model.cursors.map(({ member, x, y, tab }) => {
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
                                  `transform:translate(${(x / current.width) * 100}cqw,${(y / current.height) * 100}cqh);--member-color:${person.color}`,
                                )
                                .children(person.label);
                            })
                          : null,
                      ),
                leaseNotice,
                props.presence.visible && props.connection === "open" && !props.canGiveInput
                  ? h.span
                      .attr("class", "effect-view-only")
                      .attr("data-session-view-only", "")
                      .children(uiIcon("viewOnly", 12), "View only")
                  : null,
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
              .attr("aria-label", "Show the bar")
              .attr("data-workbench-phone-mark", "")
              .attr("inert", model.markGone ? "" : undefined)
              .on("pointerdown", ({ pointerId, pointerType, x, y }) =>
                pointerType === "touch"
                  ? Message.StartedBarSwipe({
                      pointer: pointerId,
                      at: model.phoneWide ? x : y,
                      mark: true,
                    })
                  : undefined,
              )
              .on("pointerup", ({ pointerId, x, y }) =>
                Message.FinishedBarSwipe({ pointer: pointerId, at: model.phoneWide ? x : y }),
              )
              .on("pointercancel", Message.CancelledBarSwipe())
              .on("click", Message.ShowedPhoneBar())
              .children(
                model.phoneWide
                  ? uiIcon("browserMenu", 12)
                  : current === undefined
                    ? "Show controls"
                    : siteName(current.url),
              )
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
        note === ""
          ? null
          : h.p.attr("class", "effect-workbench-report").attr("role", "status").children(note),
      );
  },
});
