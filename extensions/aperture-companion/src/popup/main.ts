import {
  buttonVariants,
  inputClassName,
  popoverContentClassName,
} from "@aperture-browser/ui/control-styles";
import { uiIcon } from "@aperture-browser/ui/icons";
import { Popover } from "effect/ui/kit";
import { Effect, Redacted, Schema, Stream } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import { hostsOf } from "../chrome.ts";
import { BaseSnapshot, connectionLabel, ConnectionDraft, Place } from "../connection.ts";
import { PopupScreen, PopupState } from "../popup-state.ts";
import { TeleportDestination } from "../schema.ts";
import { blankSnapshot, makePopup, type Popup } from "./model.ts";
import { selectedTabsLabel, tabUrlLabel } from "./tabs.ts";
import "../popup.css";

const Tab = Schema.Struct({ id: Schema.Number, title: Schema.String, detail: Schema.String });
const PresentedConnection = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  oauth: Schema.Boolean,
  places: Schema.Array(Place),
  placeId: Schema.NullOr(Schema.String),
});
const Props = Schema.Struct({
  initialized: Schema.Boolean,
  screen: PopupScreen,
  connections: Schema.Array(PresentedConnection),
  active: Schema.NullOr(PresentedConnection),
  connectionDraft: Schema.Struct({
    origin: ConnectionDraft.fields.origin,
    method: ConnectionDraft.fields.method,
    token: Schema.RedactedFromValue(Schema.String),
  }),
  draft: Schema.Struct({
    ...PopupState.fields,
  }),
  currentTab: Schema.NullOr(Schema.Number),
  tabs: Schema.Array(
    Schema.Struct({ id: Schema.Number, label: Schema.String, tabs: Schema.Array(Tab) }),
  ),
  snapshots: Schema.Array(BaseSnapshot),
  selectedLabel: Schema.String,
  busy: Schema.Boolean,
  connecting: Schema.Boolean,
  canCreateSnapshot: Schema.Boolean,
  teleportLabel: Schema.String,
  status: Schema.NullOr(
    Schema.Struct({ message: Schema.String, kind: Schema.Literals(["neutral", "error"]) }),
  ),
  awaiting: Schema.NullOr(Schema.Struct({ hosts: Schema.String, teleport: Schema.Boolean })),
  askingAccess: Schema.Boolean,
});

function present(model: ReturnType<Popup["read"]>): typeof Props.Type {
  const connection = (one: NonNullable<typeof model.connection>) => ({
    id: one.id,
    label: connectionLabel(one),
    oauth: one.oauth !== undefined,
    places: one.places,
    placeId: one.placeId,
  });
  return {
    initialized: model.initialized,
    screen: model.screen,
    connections: model.connections.map(connection),
    active: model.connection === null ? null : connection(model.connection),
    connectionDraft: {
      ...model.connectionDraft,
      token: Redacted.make(model.connectionDraft.token),
    },
    draft: { ...model.draft, connectionId: model.connection?.id ?? null, screen: model.screen },
    currentTab: model.currentTab?.id ?? null,
    tabs: model.browserWindows.map((group) => ({
      id: group.id,
      label: group.label,
      tabs: group.tabs.flatMap((tab) =>
        tab.id === undefined
          ? []
          : [
              {
                id: tab.id,
                title: tab.title?.trim() || "Tab",
                detail: tabUrlLabel(tab.url),
              },
            ],
      ),
    })),
    snapshots: model.snapshots ?? [],
    selectedLabel: selectedTabsLabel(model.selectedTabIds, model.currentTab, model.browserWindows),
    busy: model.busy,
    connecting: model.connecting,
    canCreateSnapshot: model.canCreateSnapshot,
    teleportLabel: model.teleportLabel,
    status: model.status,
    awaiting:
      model.awaiting === null
        ? null
        : {
            hosts: hostsOf(model.awaiting.origins).join(", "),
            teleport: model.awaiting.command.type === "teleport-tabs",
          },
    askingAccess: model.askingAccess,
  };
}

const Action = UiSchema.TaggedEnum({
  ChangedOrigin: { value: Schema.String },
  ChangedToken: { value: Schema.RedactedFromValue(Schema.String) },
  ChangedMethod: { method: ConnectionDraft.fields.method },
  Connected: {},
  OpenedConnections: {},
  SelectedConnection: { id: Schema.String },
  RemovedConnection: { id: Schema.String },
  ReorderedConnection: {
    id: Schema.String,
    before: Schema.String,
    placement: Schema.Literals(["before", "after"]),
  },
  OpenedHome: {},
  OpenedTabs: {},
  ClosedTabs: {},
  ToggledTab: { tab: Schema.Number, checked: Schema.Boolean },
  ActivatedTab: { tab: Schema.Number },
  ConfirmedTabs: {},
  ChangedDestination: { destination: TeleportDestination },
  ChangedPlace: { id: Schema.NullOr(Schema.String) },
  ToggledAdvanced: {},
  ChoseSnapshot: { id: Schema.String },
  EditedName: { value: Schema.String },
  EditedDescription: { value: Schema.String },
  AddedTag: {},
  EditedTag: {
    index: Schema.Number,
    part: Schema.Literals(["key", "value"]),
    value: Schema.String,
  },
  RemovedTag: { index: Schema.Number },
  Teleported: {},
  Reset: {},
  GrantedAccess: {},
  CancelledAccess: {},
});

const Message = UiSchema.TaggedEnum({
  Asked: { action: Action },
  OpenedConnectionMenu: {},
  ClosedConnectionMenu: {},
  AskedToRemove: { id: Schema.String },
  KeptConnection: {},
  ChangedTheme: { dark: Schema.Boolean },
});

class PopupAction extends Command.Service<PopupAction>()("companion/Action", {
  args: { action: Action },
}) {}

function perform(popup: Popup, action: typeof Action.Type) {
  const { actions } = popup;
  const { connectionDraft, draft } = popup.read();
  switch (action._tag) {
    case "ChangedOrigin":
      return actions.updateConnectionDraft({ ...connectionDraft, origin: action.value });
    case "ChangedToken":
      return actions.updateConnectionDraft({
        ...connectionDraft,
        token: Redacted.value(action.value),
      });
    case "ChangedMethod":
      return actions.updateConnectionDraft({ ...connectionDraft, method: action.method });
    case "Connected":
      return actions.connect();
    case "OpenedConnections":
      return actions.showScreen("add-connection");
    case "SelectedConnection":
      return actions.selectConnection(action.id);
    case "RemovedConnection":
      return actions.removeConnection(action.id);
    case "ReorderedConnection":
      return actions.reorderConnection(action.id, action.before, action.placement);
    case "OpenedHome":
      return actions.showScreen("home");
    case "OpenedTabs":
      return actions.openTabPicker();
    case "ClosedTabs":
      return actions.closeTabPicker();
    case "ToggledTab":
      return actions.toggleDraftTab(action.tab, action.checked);
    case "ActivatedTab":
      return actions.activateDraftTab(action.tab);
    case "ConfirmedTabs":
      return actions.confirmTabs();
    case "ChangedDestination":
      return actions.setDestination(action.destination);
    case "ChangedPlace":
      return actions.changePlace(action.id);
    case "ToggledAdvanced":
      return actions.updateDraft({ advanced: !draft.advanced });
    case "ChoseSnapshot":
      return actions.updateDraft({ selectedSnapshot: action.id });
    case "EditedName":
      return actions.updateDraft({ resourceName: action.value });
    case "EditedDescription":
      return actions.updateDraft({ description: action.value });
    case "AddedTag":
      return actions.updateDraft({ tags: [...draft.tags, { key: "", value: "" }] });
    case "EditedTag":
      return actions.updateDraft({
        tags: draft.tags.map((tag, index) =>
          index === action.index ? { ...tag, [action.part]: action.value } : tag,
        ),
      });
    case "RemovedTag":
      return actions.updateDraft({ tags: draft.tags.filter((_, index) => index !== action.index) });
    case "Teleported":
      return actions.teleport();
    case "Reset":
      return actions.reset();
    case "GrantedAccess":
      return actions.giveAccess();
    case "CancelledAccess":
      return actions.cancelAccess();
  }
}

const Group = "aperture:flex aperture:flex-col aperture:gap-2";
const Row = "aperture:flex aperture:items-center aperture:gap-2";
const Select =
  "aperture:h-8 aperture:min-w-0 aperture:rounded-lg aperture:border aperture:border-input aperture:bg-background aperture:px-2 aperture:text-sm";

const Companion = Html.component({
  name: "Companion",
  props: Props,
  model: Schema.Struct({
    menu: Schema.Boolean,
    removing: Schema.NullOr(Schema.String),
    dark: Schema.Boolean,
    origin: Schema.NullOr(Schema.String),
    token: Schema.NullOr(Schema.RedactedFromValue(Schema.String)),
    resourceName: Schema.NullOr(Schema.String),
    description: Schema.NullOr(Schema.String),
    destination: Schema.NullOr(TeleportDestination),
    tags: Schema.NullOr(PopupState.fields.tags),
  }),
  message: Message,
}).make({
  init: () => ({
    menu: false,
    removing: null,
    dark: false,
    origin: null,
    token: null,
    resourceName: null,
    description: null,
    destination: null,
    tags: null,
  }),
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      Message.ChangedTheme({ dark }),
    ),
  ],
  update: {
    Asked: ($, { action }) => {
      const command = PopupAction.make({ action });
      const tags = $.model.tags ?? $.props.draft.tags;
      switch (action._tag) {
        case "ChangedOrigin":
          return $.evolve({ origin: action.value }).run(command);
        case "ChangedToken":
          return $.evolve({ token: action.value }).run(command);
        case "ChangedDestination":
          return $.evolve({ destination: action.destination }).run(command);
        case "EditedName":
          return $.evolve({ resourceName: action.value }).run(command);
        case "EditedDescription":
          return $.evolve({ description: action.value }).run(command);
        case "AddedTag":
          return $.evolve({ tags: [...tags, { key: "", value: "" }] }).run(command);
        case "EditedTag":
          return $.evolve({
            tags: tags.map((tag, index) =>
              index === action.index ? { ...tag, [action.part]: action.value } : tag,
            ),
          }).run(command);
        case "RemovedTag":
          return $.evolve({ tags: tags.filter((_, index) => index !== action.index) }).run(command);
        case "SelectedConnection":
        case "OpenedConnections":
        case "RemovedConnection":
          return $.evolve({
            menu: action._tag === "RemovedConnection" && $.props.connections.length > 1,
            removing: null,
            origin: null,
            token: null,
            resourceName: null,
            description: null,
            destination: null,
            tags: null,
          }).run(command);
        case "Reset":
          return $.evolve({
            resourceName: null,
            description: null,
            destination: null,
            tags: null,
          }).run(command);
        default:
          return $.run(command);
      }
    },
    OpenedConnectionMenu: ($) => $.evolve({ menu: true, removing: null }),
    ClosedConnectionMenu: ($) => $.evolve({ menu: false, removing: null }),
    AskedToRemove: ($, { id }) => $.evolve({ removing: id }),
    KeptConnection: ($) => $.evolve({ removing: null }),
    ChangedTheme: ($, { dark }) => $.evolve({ dark }),
  },
  view: (h, model) => {
    const popup = h.props;
    const { busy, draft, status } = popup;
    const destination = model.destination ?? draft.destination;
    const ask = (action: typeof Action.Type) => Message.Asked({ action });
    const button = (
      text: string,
      message: typeof Message.Type,
      disabled = false,
      variant: "default" | "outline" | "ghost" = "outline",
      label = text,
    ) =>
      h.button
        .attr("type", "button")
        .attr("class", buttonVariants({ variant }))
        .attr("aria-label", label)
        .disabled(disabled)
        .on("click", message)
        .children(text);
    const notice =
      status === null
        ? null
        : h.p
            .attr("role", status.kind === "error" ? "alert" : "status")
            .attr(
              "class",
              status.kind === "error"
                ? "aperture:text-destructive"
                : "aperture:text-muted-foreground",
            )
            .children(status.message);
    const mark = h.img
      .attr("class", "aperture:size-8")
      .attr("src", "/icon.svg")
      .attr("alt", "Aperture");
    const area = (
      label: string,
      value: string,
      message: (value: string) => typeof Message.Type,
      id: string,
      type = "text",
    ) =>
      h.label.attr("class", Group).children(
        label,
        h.input
          .attr("class", inputClassName)
          .attr("id", id)
          .attr("type", type)
          .attr("autocomplete", "off")
          .value(value)
          .disabled(busy)
          .on("input", ({ value }) => message(value)),
      );
    const provider = () =>
      h.form
        .attr("class", Group)
        .on("submit", ask(Action.Connected()), { preventDefault: true })
        .children(
          h.header.attr("class", Row).children(mark, h.h1("Connect to Aperture")),
          area(
            "Aperture URL",
            model.origin ?? popup.connectionDraft.origin,
            (value) => ask(Action.ChangedOrigin({ value })),
            "origin",
            "url",
          ),
          popup.connectionDraft.method === "token"
            ? area(
                "API token",
                Redacted.value(model.token ?? popup.connectionDraft.token),
                (value) => ask(Action.ChangedToken({ value: Redacted.make(value) })),
                "token",
                "password",
              )
            : h.p("Sign in on Aperture and approve access."),
          notice,
          h.button
            .attr("type", "submit")
            .attr("class", buttonVariants())
            .disabled(busy)
            .children(
              popup.connecting
                ? "Connecting…"
                : popup.connectionDraft.method === "token"
                  ? "Connect with API token"
                  : "Connect with Aperture",
            ),
          button(
            popup.connectionDraft.method === "token"
              ? "Use site login instead"
              : "Use API token instead",
            ask(
              Action.ChangedMethod({
                method: popup.connectionDraft.method === "token" ? "oauth" : "token",
              }),
            ),
            busy,
            "ghost",
          ),
          popup.active === null ? null : button("Back", ask(Action.OpenedHome()), busy, "ghost"),
        );
    const tabPicker = () =>
      h.div.attr("class", Group).children(
        h.header.attr("class", Row).children(mark, h.h1("Select tabs")),
        h.div.attr("class", "aperture:max-h-96 aperture:overflow-y-auto").children(
          popup.tabs.map((group) =>
            h.section
              .key(String(group.id))
              .attr("class", Group)
              .children(
                h.h2(group.label),
                group.tabs.map((tab) => {
                  const checked = draft.draftTabIds.includes(tab.id);
                  return h.div
                    .key(String(tab.id))
                    .attr("class", Row)
                    .children(
                      h.label.attr("class", Row).children(
                        h.input
                          .attr("type", "checkbox")
                          .checked(checked)
                          .disabled(busy || tab.id === popup.currentTab)
                          .on("change", ({ checked }) =>
                            ask(Action.ToggledTab({ tab: tab.id, checked })),
                          ),
                        h.span.attr("title", tab.detail).children(tab.title),
                      ),
                      checked
                        ? button(
                            draft.draftTabIds[0] === tab.id ? "Active" : "Make active",
                            ask(Action.ActivatedTab({ tab: tab.id })),
                            busy || draft.draftTabIds[0] === tab.id,
                            "ghost",
                          )
                        : null,
                    );
                }),
              ),
          ),
        ),
        notice,
        h.footer
          .attr("class", Row)
          .children(
            button("Cancel", ask(Action.ClosedTabs()), busy),
            button("Use selected tabs", ask(Action.ConfirmedTabs()), busy, "default"),
          ),
      );
    const home = (active: NonNullable<typeof popup.active>) =>
      h.div.attr("class", Group + " companion-home").children(
        Popover(h, {
          props: { open: model.menu, align: "start", sideOffset: 4, positionMethod: "fixed" },
          onEmit: {
            RequestedOpen: () => Message.OpenedConnectionMenu(),
            RequestedClose: () => Message.ClosedConnectionMenu(),
            Settled: () => undefined,
          },
          view: (menu) =>
            h.div(
              h.header.attr("class", Row).children(
                mark,
                menu
                  .trigger({
                    element: h.button
                      .attr("type", "button")
                      .attr(
                        "class",
                        buttonVariants({
                          variant: "outline",
                          className: "aperture:min-w-0 aperture:flex-1 aperture:justify-between",
                        }),
                      )
                      .disabled(busy),
                  })
                  .children(
                    h.span.attr("class", "aperture:truncate").children(active.label),
                    uiIcon("down"),
                  ),
              ),
              menu.portal(h.div)?.children(
                menu.positioner(h.div).children(
                  menu
                    .popup(h.div.attr("class", popoverContentClassName + " companion-connections"))
                    .children(
                      popup.connections.map((item, index) => {
                        const grip = h.button
                          .attr("type", "button")
                          .attr(
                            "class",
                            buttonVariants({
                              variant: "ghost",
                              size: "icon-xs",
                              className: "aperture:cursor-grab aperture:active:cursor-grabbing",
                            }),
                          )
                          .attr("aria-label", `Reorder ${item.label}`)
                          .attr("title", "Drag to reorder")
                          .disabled(busy)
                          .on(
                            "keydown",
                            ({ key }) => {
                              const earlier = key === "ArrowUp";
                              if (busy || (!earlier && key !== "ArrowDown")) return undefined;
                              const other = popup.connections[index + (earlier ? -1 : 1)];
                              return other === undefined
                                ? undefined
                                : ask(
                                    Action.ReorderedConnection({
                                      id: item.id,
                                      before: other.id,
                                      placement: earlier ? "before" : "after",
                                    }),
                                  );
                            },
                            { preventDefault: true },
                          )
                          .children(uiIcon("grip", 12));
                        return h.div
                          .key(item.id)
                          .attr("class", "aperture:grid aperture:gap-1")
                          .dropTarget({
                            accepts: busy ? [] : ["application/x-aperture-connection"],
                            dropEffect: "move",
                          })
                          .on("drop", ({ data, y, height }) => {
                            const id = data["application/x-aperture-connection"];
                            return id === undefined ||
                              id === item.id ||
                              !popup.connections.some((one) => one.id === id)
                              ? undefined
                              : ask(
                                  Action.ReorderedConnection({
                                    id,
                                    before: item.id,
                                    placement: y < height / 2 ? "before" : "after",
                                  }),
                                );
                          })
                          .children(
                            h.div.attr("class", Row).children(
                              busy
                                ? grip
                                : grip
                                    .draggable(
                                      { "application/x-aperture-connection": item.id },
                                      { effectAllowed: "move" },
                                    )
                                    .on("dragstart", () => undefined),
                              h.button
                                .attr("type", "button")
                                .attr(
                                  "class",
                                  buttonVariants({
                                    variant: item.id === active.id ? "secondary" : "ghost",
                                    size: "sm",
                                    className:
                                      "aperture:min-w-0 aperture:flex-1 aperture:justify-start",
                                  }),
                                )
                                .disabled(busy)
                                .on("click", ask(Action.SelectedConnection({ id: item.id })))
                                .children(
                                  h.span.attr("class", "aperture:truncate").children(item.label),
                                ),
                              h.button
                                .attr("type", "button")
                                .attr(
                                  "class",
                                  buttonVariants({ variant: "ghost", size: "icon-xs" }),
                                )
                                .attr(
                                  "aria-label",
                                  `${item.oauth ? "Disconnect" : "Remove"} ${item.label}`,
                                )
                                .attr("title", item.oauth ? "Disconnect" : "Remove")
                                .disabled(busy)
                                .on("click", Message.AskedToRemove({ id: item.id }))
                                .children(uiIcon("delete", 12)),
                            ),
                            model.removing === item.id
                              ? h.div
                                  .attr("class", Row + " aperture:justify-between")
                                  .attr("role", "group")
                                  .attr("aria-label", `Confirm removal of ${item.label}`)
                                  .children(
                                    h.p
                                      .attr(
                                        "class",
                                        "aperture:truncate aperture:text-xs aperture:text-muted-foreground",
                                      )
                                      .children(
                                        item.oauth
                                          ? "Disconnect and revoke access?"
                                          : "Remove this connection?",
                                      ),
                                    h.div.attr("class", Row).children(
                                      button("Cancel", Message.KeptConnection(), busy, "ghost"),
                                      h.button
                                        .attr("type", "button")
                                        .attr(
                                          "class",
                                          buttonVariants({ variant: "destructive", size: "xs" }),
                                        )
                                        .disabled(busy)
                                        .on("click", ask(Action.RemovedConnection({ id: item.id })))
                                        .children(item.oauth ? "Disconnect" : "Remove"),
                                    ),
                                  )
                              : null,
                          );
                      }),
                      h.hr,
                      h.button
                        .attr("type", "button")
                        .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                        .disabled(busy)
                        .on("click", ask(Action.OpenedConnections()))
                        .children(uiIcon("newTab"), "Add connection"),
                    ),
                ),
              ),
            ),
        }),
        h.div.attr("class", Group + " companion-home-content").children(
          h.label.attr("class", Group).children(
            "Tabs",
            h.button
              .attr("id", "teleport-tabs")
              .attr("type", "button")
              .attr(
                "class",
                buttonVariants({
                  variant: "outline",
                  className:
                    "aperture:w-full aperture:min-w-0 aperture:justify-between aperture:font-normal",
                }),
              )
              .disabled(busy)
              .on("click", ask(Action.OpenedTabs()))
              .children(
                h.span.attr("class", "aperture:truncate").children(popup.selectedLabel),
                uiIcon("next"),
              ),
          ),
          h.div
            .attr("class", Row)
            .children(
              button(
                "Session",
                ask(Action.ChangedDestination({ destination: "session" })),
                busy,
                destination === "session" ? "default" : "outline",
              ),
              button(
                "Snapshot",
                ask(Action.ChangedDestination({ destination: "snapshot" })),
                busy || !popup.canCreateSnapshot,
                destination === "snapshot" ? "default" : "outline",
              ),
            ),
          active.places.length > 1
            ? h.label.attr("class", Group).children(
                "Workspace",
                h.select
                  .attr("class", Select)
                  .attr("aria-label", "Workspace")
                  .value(active.placeId ?? "")
                  .disabled(busy)
                  .on("change", ({ value }) => ask(Action.ChangedPlace({ id: value || null })))
                  .children(
                    active.places.map((place) =>
                      h.option
                        .key(place.id ?? "")
                        .attr("value", place.id ?? "")
                        .children(place.name),
                    ),
                  ),
              )
            : null,
          button(
            draft.advanced ? "Hide advanced options" : "Advanced options",
            ask(Action.ToggledAdvanced()),
            busy,
            "ghost",
          ),
          draft.advanced || destination === "snapshot"
            ? area(
                destination === "snapshot" ? "Snapshot name" : "Session name",
                model.resourceName ?? draft.resourceName,
                (value) => ask(Action.EditedName({ value })),
                "resource-name",
              )
            : null,
          draft.advanced
            ? h.div.attr("class", Group).children(
                destination === "snapshot"
                  ? h.label.attr("class", Group).children(
                      "Description",
                      h.textarea
                        .attr("class", inputClassName)
                        .value(model.description ?? draft.description)
                        .disabled(busy)
                        .on("input", ({ value }) => ask(Action.EditedDescription({ value }))),
                    )
                  : null,
                h.label.attr("class", Group).children(
                  "Base snapshot",
                  h.select
                    .attr("class", Select)
                    .value(draft.selectedSnapshot)
                    .disabled(busy)
                    .on("change", ({ value }) => ask(Action.ChoseSnapshot({ id: value })))
                    .children(
                      h.option.attr("value", blankSnapshot).children("Blank"),
                      popup.snapshots.map((one) =>
                        h.option.key(one.id).attr("value", one.id).children(one.name),
                      ),
                    ),
                ),
                (model.tags ?? draft.tags).map((tag, index) =>
                  h.div
                    .key(String(index))
                    .attr("class", Row)
                    .children(
                      h.input
                        .attr("class", inputClassName)
                        .attr("aria-label", `Tag ${index + 1} key`)
                        .value(tag.key)
                        .disabled(busy)
                        .on("input", ({ value }) =>
                          ask(Action.EditedTag({ index, part: "key", value })),
                        ),
                      h.input
                        .attr("class", inputClassName)
                        .attr("aria-label", `Tag ${index + 1} value`)
                        .value(tag.value)
                        .disabled(busy)
                        .on("input", ({ value }) =>
                          ask(Action.EditedTag({ index, part: "value", value })),
                        ),
                      button("×", ask(Action.RemovedTag({ index })), busy, "ghost", "Remove tag"),
                    ),
                ),
                button("Add tag", ask(Action.AddedTag()), busy, "ghost"),
              )
            : null,
          notice,
        ),
        h.footer.attr("class", Row).children(
          h.button
            .attr("type", "button")
            .attr("class", buttonVariants({ variant: "outline", size: "icon" }))
            .attr("aria-label", "Reset")
            .attr("title", "Reset")
            .disabled(busy)
            .on("click", ask(Action.Reset()))
            .children(uiIcon("reload")),
          button(
            popup.teleportLabel,
            ask(Action.Teleported()),
            busy || popup.selectedLabel === "Select tabs",
            "default",
          ).attr("class", buttonVariants({ className: "aperture:flex-1" })),
        ),
      );
    const awaiting = popup.awaiting;
    return h.main
      .attr(
        "class",
        `aperture-root ${model.dark ? "aperture-dark" : ""} aperture:flex aperture:min-h-96 aperture:w-96 aperture:flex-col aperture:gap-3 aperture:bg-background aperture:p-3 aperture:text-sm`,
      )
      .children(
        !popup.initialized
          ? "Loading…"
          : awaiting !== null
            ? h.section
                .attr("class", Group)
                .children(
                  h.header.attr("class", Row).children(mark, h.h1("Site access is needed")),
                  h.p
                    .attr(
                      "data-companion-access",
                      awaiting.teleport
                        ? "teleport-tabs"
                        : popup.connectionDraft.method === "oauth"
                          ? "connect-oauth"
                          : "connect",
                    )
                    .children(`Access was not given for ${awaiting.hosts}.`),
                  notice,
                  h.footer
                    .attr("class", Row)
                    .children(
                      button("Cancel", ask(Action.CancelledAccess()), popup.askingAccess),
                      button(
                        "Give access",
                        ask(Action.GrantedAccess()),
                        popup.askingAccess,
                        "default",
                      ),
                    ),
                )
            : popup.screen === "tabs"
              ? tabPicker()
              : popup.screen === "home" && popup.active !== null
                ? home(popup.active)
                : provider(),
      );
  },
});

const root = document.getElementById("root");
if (root !== null) {
  const running = Effect.scoped(
    Effect.gen(function* () {
      const popup = yield* makePopup();
      const component = Companion.pipe(
        Component.provide(
          PopupAction.toLayer(({ action }) =>
            Effect.promise(async () => {
              await perform(popup, action);
            }),
          ),
        ),
      );
      const view = yield* BrowserHost.mountEffect(component, present(popup.read()), root, {
        head: false,
      });
      yield* Stream.runForEach(popup.changes, (state) =>
        Effect.sync(() => view.setProps(present(state))),
      );
    }),
  );
  const leave = Stream.fromEventListener<PageTransitionEvent>(window, "pagehide").pipe(
    Stream.filter((event) => !event.persisted),
    Stream.runHead,
  );
  Effect.runFork(Effect.raceFirst(running, leave));
}
