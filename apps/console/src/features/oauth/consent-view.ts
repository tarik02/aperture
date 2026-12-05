import { covers, CurrentAccount, Scope } from "@aperture-browser/control-api";
import {
  buttonVariants,
  inputClassName,
  popoverContentClassName,
} from "@aperture-browser/ui/control-styles";
import { Cause, Effect, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import { Combobox } from "effect/ui/kit";
import { authMark } from "#/features/auth/auth-view.ts";
import { askedIn, GROUPS, USUAL } from "./consent-request.ts";
import {
  ResourceOption,
  RESOURCE_KINDS,
  offeredResources,
  resourcesOf,
} from "#/features/token/resource-choices.ts";
import { ticked, withBrought } from "#/features/token/scopes.ts";
import { requestAs } from "#/lib/api.ts";
import { browserHttp } from "#/lib/browser-http.ts";
import { told } from "#/lib/response.ts";
import { onSignChange } from "#/lib/sign.ts";
import { token } from "#/lib/token.ts";

const ErrorText = Schema.String;
class AppName extends Query.Service<AppName>()("console/OAuthApp", {
  success: Schema.String,
  error: ErrorText,
  staleTime: "Infinity",
}) {}

class Resources extends Query.Service<Resources>()("console/OAuthResources", {
  success: Schema.Array(ResourceOption),
  staleTime: 0,
}) {}

const Message = UiSchema.TaggedEnum({
  ChangedTheme: { dark: Schema.Boolean },
  Checked: { scope: Scope, checked: Schema.Boolean },
  OpenedResources: {},
  ClosedResources: {},
  Searched: { value: Schema.String },
  ChoseResources: { values: Schema.Array(Schema.String) },
  RemovedResource: { value: Schema.String },
  Approved: {},
  Denied: {},
  Refused: { reason: ErrorText },
});
class Answer extends Command.Service<Answer>()("console/AnswerOAuthRequest", {
  args: {
    allow: Schema.Boolean,
    scopes: Schema.Array(Scope),
    resources: Schema.Array(ResourceOption),
  },
  success: Message,
}) {}

const CONSENT =
  "aperture:flex aperture:w-full aperture:max-w-lg aperture:min-w-0 aperture:flex-col aperture:gap-4 aperture:rounded-xl aperture:border aperture:bg-card aperture:p-6 aperture:shadow-sm aperture:wrap-anywhere aperture:sm:my-auto";
const NOTE = "aperture:text-center aperture:text-sm aperture:text-muted-foreground";

const Consent = Html.component({
  name: "ConsoleConsent",
  props: Schema.Struct({
    accountName: Schema.String,
    redirectHost: Schema.String,
    scopes: Schema.Array(Scope),
    admin: Schema.Boolean,
    hasRequest: Schema.Boolean,
  }),
  model: Schema.Struct({
    dark: Schema.Boolean,
    scopes: Schema.Array(Scope),
    selected: Schema.Array(ResourceOption),
    picker: Schema.Boolean,
    search: Schema.String,
    answering: Schema.Boolean,
    error: Schema.String,
  }),
  message: Message,
  queries: {
    name: { query: AppName, args: () => ({}) },
    resources: { query: Resources, args: () => ({}) },
  },
}).make({
  init: ($) => ({
    dark: false,
    scopes: $.props.scopes,
    selected: [],
    picker: false,
    search: "",
    answering: false,
    error: "",
  }),
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      Message.ChangedTheme({ dark }),
    ),
  ],
  update: {
    ChangedTheme: ($, { dark }) => $.evolve({ dark }),
    Checked: ($, { scope, checked }) =>
      $.evolve({ scopes: ticked($.model.scopes, scope, checked), error: "" }),
    OpenedResources: ($) => $.evolve({ picker: true }),
    ClosedResources: ($) => $.evolve({ picker: false, search: "" }),
    Searched: ($, { value }) => $.evolve({ search: value }),
    ChoseResources: ($, { values }) => {
      const byValue = new Map(
        [
          ...$.model.selected,
          ...Option.getOrElse(AsyncResult.value($.queries.resources), () => []),
        ].map((one) => [one.value, one]),
      );
      return $.evolve({ selected: values.flatMap((value) => byValue.get(value) ?? []) });
    },
    RemovedResource: ($, { value }) =>
      $.evolve({ selected: $.model.selected.filter((one) => one.value !== value) }),
    Approved: ($) => {
      if ($.model.answering) return $.model;
      const { scopes, selected } = $.model;
      return scopes.length === 0
        ? $.evolve({ error: "Tick at least one scope." })
        : $.evolve({ answering: true, error: "" }).run(
            Answer.make({ allow: true, scopes, resources: selected }),
          );
    },
    Denied: ($) =>
      $.model.answering
        ? $.model
        : $.evolve({ answering: true }).run(
            Answer.make({ allow: false, scopes: [], resources: [] }),
          ),
    Refused: ($, { reason }) => $.evolve({ answering: false, error: reason }),
  },
  view: (h, model) => {
    const name = h.queries.name;
    const failure =
      name._tag === "Failure"
        ? Option.getOrUndefined(Cause.findErrorOption(name.cause))
        : undefined;
    const app = Option.getOrUndefined(AsyncResult.value(name));
    const { hasRequest, accountName, redirectHost, admin } = h.props;
    const title = !hasRequest
      ? "Nothing to decide"
      : failure !== undefined
        ? "This app cannot be connected"
        : app === undefined
          ? "Asking who this is…"
          : `Connect ${app}?`;
    const resources: readonly ResourceOption[] = Option.getOrElse(
      AsyncResult.value(h.queries.resources),
      () => [],
    );
    const supplied = new Map([...model.selected, ...resources].map((one) => [one.value, one]));
    const picker = () =>
      Combobox(h, {
        props: {
          open: model.picker,
          value: model.selected.map((one) => one.value),
          inputValue: model.search,
          items: [...supplied.values()].map((one) => ({
            value: one.value,
            label: `${one.label} ${one.id}`,
            group: RESOURCE_KINDS[one.kind].group,
          })),
          multiple: true,
          inputInPopup: true,
          autoHighlight: true,
          disabled: model.answering,
          id: "consent-resources",
          align: "start",
          sideOffset: 4,
        },
        onEmit: {
          RequestedOpen: () => Message.OpenedResources(),
          RequestedClose: () => Message.ClosedResources(),
          RequestedInputValue: ({ inputValue }) => Message.Searched({ value: inputValue }),
          Picked: ({ value }) =>
            Array.isArray(value) ? Message.ChoseResources({ values: value }) : undefined,
          Highlighted: () => undefined,
          Settled: () => undefined,
        },
        view: (box) =>
          h.div.attr("class", "aperture:relative").children(
            box
              .trigger(
                h.button
                  .attr(
                    "class",
                    `${inputClassName} aperture:justify-start aperture:overflow-hidden aperture:pr-16 aperture:text-left aperture:whitespace-nowrap`,
                  )
                  .attr("type", "button")
                  .attr("aria-label", "Among")
                  .attr("data-console-token-resources", ""),
              )
              .children(
                model.selected.length === 0
                  ? "Everything this account reaches"
                  : model.selected
                      .map((one) => `${RESOURCE_KINDS[one.kind].one}: ${one.label}`)
                      .join(", "),
              ),
            h.div
              .attr(
                "class",
                "aperture:absolute aperture:inset-y-0 aperture:right-2 aperture:flex aperture:items-center aperture:gap-1",
              )
              .children(
                model.selected.map((one) =>
                  h.span
                    .key(one.value)
                    .attr("data-console-token-resource-chosen", one.value)
                    .children(
                      h.button
                        .attr("type", "button")
                        .attr("class", buttonVariants({ variant: "ghost", size: "icon-xs" }))
                        .attr("data-slot", "picker-chip-remove")
                        .attr("aria-label", `Remove ${one.label}`)
                        .attr("title", `Remove ${one.label}`)
                        .disabled(model.answering)
                        .on("click", Message.RemovedResource({ value: one.value }))
                        .children("×"),
                    ),
                ),
              ),
            box.positioner(h.div).children(
              box
                .popup(
                  h.div.attr(
                    "class",
                    `${popoverContentClassName} aperture:w-[var(--anchor-width)] aperture:max-w-[var(--available-width)]`,
                  ),
                )
                .children(
                  model.picker
                    ? box.input(
                        h.input
                          .attr("class", inputClassName)
                          .attr("aria-label", "Search workspaces, sessions and snapshots")
                          .attr("placeholder", "Search by name or id")
                          .attr("data-console-token-resources-search", ""),
                      )
                    : null,
                  box.empty(h.div.attr("class", `${NOTE} aperture:py-2`)).children("Nothing found"),
                  box
                    .list(h.div.attr("class", "aperture:max-h-56 aperture:overflow-y-auto"))
                    .children(
                      box.groups.map((group) =>
                        box.group({ element: h.div, group: group.key ?? "" }).children(
                          box
                            .groupLabel({
                              element: h.div.attr(
                                "class",
                                "aperture:px-2 aperture:py-1 aperture:text-xs aperture:text-muted-foreground",
                              ),
                              group: group.key ?? "",
                            })
                            .children(group.key ?? ""),
                          group.items.flatMap(({ value }) => {
                            const option = supplied.get(value);
                            if (option === undefined) return [];
                            return box
                              .item({
                                element: h.div
                                  .attr(
                                    "class",
                                    "aperture:flex aperture:cursor-default aperture:items-center aperture:gap-2 aperture:rounded-md aperture:px-2 aperture:py-1.5 aperture:data-highlighted:bg-accent",
                                  )
                                  .attr("data-console-token-resource", value),
                                value,
                              })
                              .children(
                                h.div
                                  .attr("class", "aperture:grid aperture:min-w-0 aperture:flex-1")
                                  .children(
                                    h.span
                                      .attr("class", "aperture:truncate")
                                      .children(option.label),
                                    h.small
                                      .attr(
                                        "class",
                                        "aperture:truncate aperture:font-mono aperture:text-muted-foreground",
                                      )
                                      .children(option.id),
                                  ),
                                box.itemIndicator({ element: h.span, value })?.children("✓"),
                              );
                          }),
                        ),
                      ),
                    ),
                ),
            ),
          ),
      });
    return h.main
      .attr(
        "class",
        `aperture-root ${model.dark ? "aperture-dark" : ""} aperture:flex aperture:h-full aperture:items-start aperture:justify-center aperture:overflow-y-auto aperture:bg-muted/40 aperture:p-4 aperture:pt-[max(1rem,env(safe-area-inset-top))] aperture:sm:items-center`,
      )
      .children(
        h.div.attr("data-app-window-titlebar", "over").attr("aria-hidden", "true"),
        h.section
          .attr("data-console-consent", "")
          .attr("class", CONSENT)
          .children(
            h.header
              .attr("class", "aperture:grid aperture:justify-items-center aperture:gap-3")
              .children(
                authMark(),
                h.h1
                  .attr("class", "aperture:text-center aperture:text-base aperture:font-semibold")
                  .children(title),
              ),
            !hasRequest
              ? h.p
                  .attr("class", NOTE)
                  .children(
                    "This address is no request of an app. Start connecting from the app again.",
                  )
              : failure !== undefined
                ? h.p
                    .attr("role", "alert")
                    .attr("class", "aperture:text-sm aperture:text-destructive")
                    .children(failure)
                : app === undefined
                  ? null
                  : h.form
                      .attr("class", "aperture:grid aperture:gap-4")
                      .on("submit", Message.Approved(), { preventDefault: true })
                      .children(
                        h.p
                          .attr("class", NOTE)
                          .children(
                            `It acts as ${accountName}, and goes back to `,
                            h.span
                              .attr(
                                "class",
                                "aperture:font-mono aperture:text-xs aperture:text-foreground",
                              )
                              .children(redirectHost),
                            ".",
                          ),
                        h.fieldset
                          .attr("class", "aperture:grid aperture:gap-2")
                          .disabled(model.answering)
                          .children(
                            h.legend
                              .attr("class", "aperture:mb-1 aperture:text-sm aperture:font-medium")
                              .children("It may"),
                            GROUPS.filter((group) => admin || group.label !== "Administration").map(
                              (group) =>
                                h.div
                                  .key(group.label)
                                  .attr("role", "group")
                                  .attr("aria-label", group.label)
                                  .attr("data-console-scope-group", group.label)
                                  .attr(
                                    "class",
                                    "aperture:grid aperture:grid-cols-2 aperture:gap-x-3 aperture:gap-y-2 aperture:border-t aperture:pt-3 aperture:text-sm aperture:first:border-t-0 aperture:first:pt-0 aperture:sm:grid-cols-[7.5rem_1fr_1fr]",
                                  )
                                  .children(
                                    h.span
                                      .attr(
                                        "class",
                                        "aperture:col-span-full aperture:text-xs aperture:font-medium aperture:text-muted-foreground",
                                      )
                                      .children(group.label),
                                    group.things.flatMap((thing) => [
                                      h.span
                                        .key(thing.name)
                                        .attr(
                                          "class",
                                          "aperture:col-span-full aperture:sm:col-span-1",
                                        )
                                        .children(thing.name),
                                      ...thing.levels.map(({ scope, lets }) => {
                                        const checked = model.scopes.includes(scope);
                                        return h.label
                                          .key(scope)
                                          .attr(
                                            "class",
                                            `aperture:flex aperture:items-start aperture:gap-2.5 ${thing.levels.length === 1 ? "aperture:col-span-2" : ""}`,
                                          )
                                          .children(
                                            h.input
                                              .attr("type", "checkbox")
                                              .attr(
                                                "class",
                                                "aperture:mt-0.5 aperture:size-4 aperture:shrink-0 aperture:accent-primary",
                                              )
                                              .attr("data-console-scope", scope)
                                              .attr("data-checked", checked ? "" : undefined)
                                              .checked(checked)
                                              .on(
                                                "change",
                                                Message.Checked({ scope, checked: !checked }),
                                              ),
                                            h.span
                                              .attr(
                                                "class",
                                                "aperture:grid aperture:min-w-0 aperture:gap-0.5",
                                              )
                                              .children(
                                                lets,
                                                h.small
                                                  .attr(
                                                    "class",
                                                    "aperture:font-mono aperture:text-xs aperture:text-muted-foreground",
                                                  )
                                                  .children(scope),
                                              ),
                                          );
                                      }),
                                    ]),
                                  ),
                            ),
                            h.p
                              .attr(
                                "class",
                                "aperture:min-h-4 aperture:text-xs aperture:text-destructive",
                              )
                              .attr("role", model.error === "" ? undefined : "alert")
                              .children(model.error),
                          ),
                        h.div
                          .attr("class", "aperture:grid aperture:gap-1.5")
                          .attr("data-console-consent-reach", "")
                          .children(
                            h.label
                              .attr("for", "consent-resources")
                              .attr("class", "aperture:text-sm aperture:font-medium")
                              .children("Among"),
                            picker(),
                          ),
                        h.div
                          .attr("class", "aperture:flex aperture:justify-end aperture:gap-2")
                          .children(
                            h.button
                              .attr("type", "button")
                              .attr("data-console-consent-deny", "")
                              .attr("class", buttonVariants({ variant: "outline" }))
                              .disabled(model.answering)
                              .on("click", Message.Denied())
                              .children("Deny"),
                            h.button
                              .attr("type", "submit")
                              .attr("data-console-consent-allow", "")
                              .attr("class", buttonVariants())
                              .disabled(model.answering)
                              .children("Connect"),
                          ),
                      ),
          ),
      );
  },
});

export function mountConsent(container: HTMLElement, account: typeof CurrentAccount.Type) {
  const view = container.ownerDocument.defaultView;
  if (view === null) return;
  const asked = askedIn(view.location.search);
  const admin = account.admin && covers(account.scopes, "admin");
  const bearer = token();
  const component = Consent.pipe(
    Component.provide(
      AppName.toLayer(() =>
        asked === undefined
          ? Effect.succeed("")
          : requestAs(bearer, (api) => api.grants.asking({ query: asked })).pipe(
              Effect.provide(browserHttp),
              Effect.map((app) => app.clientName),
              Effect.mapError((error) => told(error)),
            ),
      ),
    ),
    Component.provide(
      Resources.toLayer(() =>
        asked === undefined
          ? Effect.succeed([])
          : requestAs(bearer, (client) => offeredResources(client, account)).pipe(
              Effect.provide(browserHttp),
              Effect.orElseSucceed(() => []),
            ),
      ),
    ),
    Component.provide(
      Answer.toLayer(({ allow, scopes, resources }) => {
        if (asked === undefined)
          return Effect.succeed(Message.Refused({ reason: "There is no app to connect." }));
        if (!allow)
          return Effect.sync(() => {
            const back = new URL(asked.redirectUri);
            back.searchParams.set("error", "access_denied");
            if (asked.state !== undefined) back.searchParams.set("state", asked.state);
            view.location.assign(back);
            return Component.noop;
          }).pipe(Effect.as(Message.Refused({ reason: "" })));
        const [first, ...others] = scopes;
        if (first === undefined)
          return Effect.succeed(Message.Refused({ reason: "Tick at least one scope." }));
        return requestAs(bearer, (api) =>
          api.grants.approve({
            payload: {
              clientId: asked.clientId,
              redirectUri: asked.redirectUri,
              codeChallenge: asked.codeChallenge,
              state: asked.state,
              scopes: [first, ...others],
              resources: resourcesOf(resources),
            },
          }),
        ).pipe(
          Effect.provide(browserHttp),
          Effect.match({
            onSuccess: ({ redirectTo }) => {
              view.location.assign(redirectTo);
              return Message.Refused({ reason: "" });
            },
            onFailure: (error) =>
              Message.Refused({ reason: told(error, "The app was not connected.") }),
          }),
        );
      }),
    ),
  );
  const redirectUri = asked?.redirectUri ?? "";
  const requested = asked?.scopes.length ? asked.scopes : USUAL;
  container.ownerDocument.title = "Aperture | Connect an app";
  const page = Effect.scoped(
    BrowserHost.mountEffect(
      component,
      {
        accountName: account.name,
        admin,
        redirectHost: URL.canParse(redirectUri)
          ? new URL(redirectUri).host || redirectUri
          : redirectUri,
        hasRequest: asked !== undefined,
        scopes: withBrought(requested.filter((scope) => admin || scope !== "admin")),
      },
      container,
      { head: false },
    ).pipe(Effect.andThen(Effect.never)),
  );
  const accountChanged = Effect.callback<void>((resume) => {
    const unsub = onSignChange(() => resume(Effect.void));
    return Effect.sync(unsub);
  }).pipe(Effect.tap(() => Effect.sync(() => view.location.reload())));
  const leave = Stream.fromEventListener<PageTransitionEvent>(view, "pagehide").pipe(
    Stream.filter((event) => !event.persisted),
    Stream.runHead,
  );
  const owner = Effect.runFork(Effect.raceFirst(page, Effect.raceFirst(leave, accountChanged)));
  return () => owner.interruptUnsafe();
}
