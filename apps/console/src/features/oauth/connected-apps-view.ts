import { Grant } from "@aperture-browser/control-api";
import { buttonVariants, popoverContentClassName } from "@aperture-browser/ui/control-styles";
import { Cause, Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { ContextMenu } from "effect/ui/kit";
import { RESOURCE_KINDS, ResourceKind } from "#/features/token/resource-choices.ts";
import { requestAs } from "#/lib/api.ts";
import { browserHttp } from "#/lib/browser-http.ts";
import { told } from "#/lib/response.ts";
import { token } from "#/lib/token.ts";
import { when } from "#/lib/when.ts";

class Grants extends Query.Service<Grants>()("console/Connections", {
  success: Schema.Array(Grant),
  error: Schema.String,
  staleTime: 0,
}) {}

const Message = UiSchema.TaggedEnum({
  Connecting: {},
  OpenedContext: { id: Schema.String },
  ClosedContext: {},
  Confirming: { id: Schema.String },
  Cancelled: {},
  Disconnecting: {},
  Disconnected: {},
  Refused: { reason: Schema.String },
});
const Events = UiSchema.TaggedEnum({ Connect: {} });

class Disconnect extends Command.Service<Disconnect>()("console/DisconnectApp", {
  args: { id: Schema.String },
  success: Message,
  invalidates: () => [Grants],
}) {}

const GRID =
  "aperture:grid aperture:grid-cols-[minmax(10rem,1fr)_minmax(11rem,1.3fr)_minmax(9rem,1fr)_minmax(8rem,0.8fr)_auto] aperture:items-center aperture:gap-4 aperture:border-b aperture:px-2 aperture:py-2";
const BADGE =
  "aperture:inline-flex aperture:rounded-full aperture:bg-secondary aperture:px-2 aperture:py-0.5 aperture:text-xs aperture:whitespace-nowrap";

const Connections = Html.component({
  name: "ConsoleConnections",
  model: Schema.Struct({
    context: Schema.NullOr(Schema.String),
    target: Schema.NullOr(Schema.String),
    pending: Schema.Boolean,
    error: Schema.String,
  }),
  message: Message,
  events: Events,
  queries: { grants: { query: Grants, args: () => ({}) } },
}).make({
  init: () => ({ context: null, target: null, pending: false, error: "" }),
  update: {
    Connecting: ($) => $.set($.model).emit(Events.Connect()),
    OpenedContext: ($, { id }) => $.evolve({ context: id }),
    ClosedContext: ($) => $.evolve({ context: null }),
    Confirming: ($, { id }) => $.evolve({ target: id, context: null, error: "" }),
    Cancelled: ($) => ($.model.pending ? $.model : $.evolve({ target: null })),
    Disconnecting: ($) =>
      $.model.target === null || $.model.pending
        ? $.model
        : $.evolve({ pending: true }).run(Disconnect.make({ id: $.model.target })),
    Disconnected: ($) => $.evolve({ target: null, pending: false }),
    Refused: ($, { reason }) => $.evolve({ pending: false, error: reason }),
  },
  view: (h, model) => {
    const result = h.queries.grants;
    const grants = Option.getOrElse(AsyncResult.value(result), () => []);
    const target = grants.find((grant) => grant.id === model.target);
    return h.div
      .attr(
        "class",
        "aperture:flex aperture:h-full aperture:min-h-0 aperture:min-w-0 aperture:flex-col aperture:gap-2 aperture:p-3",
      )
      .children(
        result._tag === "Failure"
          ? h.p
              .attr("role", "alert")
              .attr("class", "aperture:text-sm aperture:text-destructive")
              .children(
                Option.getOrUndefined(Cause.findErrorOption(result.cause)) ??
                  "The apps could not be listed.",
              )
          : result._tag === "Success" && grants.length === 0
            ? h.section
                .attr(
                  "class",
                  "aperture:grid aperture:justify-items-center aperture:gap-4 aperture:px-4 aperture:py-16",
                )
                .children(
                  h.h2
                    .attr("class", "aperture:text-sm aperture:font-medium")
                    .children("No connected apps yet"),
                  h.button
                    .attr("type", "button")
                    .attr("class", buttonVariants({ size: "sm" }))
                    .on("click", Message.Connecting())
                    .children("Connect an MCP client"),
                )
            : h.div
                .attr("class", "aperture:min-w-0 aperture:overflow-auto")
                .attr("role", "table")
                .attr("aria-label", "Connected apps")
                .attr("aria-busy", result._tag === "Initial" ? "true" : undefined)
                .children(
                  h.div
                    .attr(
                      "class",
                      `${GRID} aperture:sticky aperture:top-0 aperture:bg-background aperture:text-sm aperture:font-medium aperture:text-muted-foreground`,
                    )
                    .attr("role", "row")
                    .children(
                      ["App", "Scopes", "Resources", "Connected", "Actions"].map((label) =>
                        h.span
                          .attr("role", "columnheader")
                          .attr("class", label === "Actions" ? "aperture:sr-only" : undefined)
                          .children(label),
                      ),
                    ),
                  grants.map((grant) =>
                    ContextMenu(h, {
                      key: grant.id,
                      props: {
                        open: grant.id === model.context,
                        items: [{ value: "disconnect", label: "Disconnect" }],
                      },
                      onEmit: {
                        RequestedOpen: () => Message.OpenedContext({ id: grant.id }),
                        RequestedClose: () => Message.ClosedContext(),
                        Picked: () => Message.Confirming({ id: grant.id }),
                        Highlighted: () => undefined,
                        Settled: () => undefined,
                      },
                      view: (menu) =>
                        h.div(
                          menu
                            .trigger(
                              h.div
                                .attr("class", `${GRID} aperture:text-sm`)
                                .attr("data-console-grant", grant.clientName),
                            )
                            .attr("role", "row")
                            .children(
                              h.span
                                .attr("role", "cell")
                                .attr("title", grant.clientName)
                                .attr("class", "aperture:truncate aperture:font-medium")
                                .children(grant.clientName),
                              h.span
                                .attr("role", "cell")
                                .attr("class", "aperture:flex aperture:flex-wrap aperture:gap-1")
                                .children(
                                  grant.scopes
                                    .slice(0, 3)
                                    .map((scope) =>
                                      h.span
                                        .key(scope)
                                        .attr("data-console-grant-scope", scope)
                                        .attr("class", BADGE)
                                        .children(scope),
                                    ),
                                  grant.scopes.length <= 3
                                    ? null
                                    : h.span
                                        .attr("class", BADGE)
                                        .attr("title", grant.scopes.slice(3).join("\n"))
                                        .children(`+${grant.scopes.length - 3}`),
                                ),
                              h.span
                                .attr("role", "cell")
                                .attr("class", "aperture:flex aperture:flex-wrap aperture:gap-1")
                                .children(
                                  grant.resources === null
                                    ? h.span.attr("class", BADGE).children("All resources")
                                    : ResourceKind.literals.flatMap((kind) => {
                                        const ids = grant.resources?.[kind] ?? [];
                                        return ids.length === 0
                                          ? []
                                          : h.span
                                              .key(kind)
                                              .attr("class", BADGE)
                                              .attr("title", ids.join("\n"))
                                              .children(
                                                `${ids.length} ${ids.length === 1 ? RESOURCE_KINDS[kind].one.toLowerCase() : kind}`,
                                              );
                                      }),
                                ),
                              h.time
                                .attr("role", "cell")
                                .attr("class", "aperture:text-muted-foreground")
                                .children(when.format(grant.createdAt.epochMilliseconds)),
                              h.div.attr("role", "cell").children(
                                h.button
                                  .attr("type", "button")
                                  .attr("class", buttonVariants({ variant: "ghost", size: "sm" }))
                                  .on("click", Message.Confirming({ id: grant.id }))
                                  .children("Disconnect"),
                              ),
                            ),
                          menu.positioner(h.div).children(
                            menu.popup(h.div.attr("class", popoverContentClassName)).children(
                              menu
                                .item({
                                  element: h.div.attr(
                                    "class",
                                    "aperture:cursor-default aperture:rounded-md aperture:px-2 aperture:py-1 aperture:text-sm aperture:text-destructive aperture:data-highlighted:bg-destructive/10",
                                  ),
                                  value: "disconnect",
                                  closeOnClick: false,
                                })
                                .children("Disconnect"),
                            ),
                          ),
                        ),
                    }),
                  ),
                ),
        target === undefined
          ? null
          : h.dialog
              .modal(true)
              .on("close", Message.Cancelled())
              .attr("data-slot", "dialog-content")
              .attr("aria-labelledby", "disconnect-title")
              .attr(
                "class",
                "aperture:m-auto aperture:w-[min(90vw,24rem)] aperture:rounded-xl aperture:border aperture:bg-background aperture:p-5 aperture:text-foreground aperture:shadow-lg aperture:backdrop:bg-black/40",
              )
              .children(
                h.h2
                  .attr("id", "disconnect-title")
                  .attr("class", "aperture:font-semibold")
                  .children(`Disconnect ${target.clientName}?`),
                h.p
                  .attr("class", "aperture:mt-2 aperture:text-sm aperture:text-muted-foreground")
                  .children("It is let in no more until someone connects it again."),
                model.error === ""
                  ? null
                  : h.p
                      .attr("role", "alert")
                      .attr("class", "aperture:mt-2 aperture:text-sm aperture:text-destructive")
                      .children(model.error),
                h.div
                  .attr("data-slot", "dialog-footer")
                  .attr("class", "aperture:mt-4 aperture:flex aperture:justify-end aperture:gap-2")
                  .children(
                    h.button
                      .attr("type", "button")
                      .attr("class", buttonVariants({ variant: "outline" }))
                      .disabled(model.pending)
                      .on("click", Message.Cancelled())
                      .children("Cancel"),
                    h.button
                      .attr("type", "button")
                      .attr("class", buttonVariants({ variant: "destructive" }))
                      .disabled(model.pending)
                      .on("click", Message.Disconnecting())
                      .children("Disconnect"),
                  ),
              ),
      );
  },
});

export function mountConnectedApps(container: HTMLElement, connect: () => void) {
  const component = Connections.pipe(
    Component.provide(
      Grants.toLayer(() =>
        requestAs(token(), (client) => client.grants.list()).pipe(
          Effect.mapError((error) => told(error)),
          Effect.provide(browserHttp),
        ),
      ),
    ),
    Component.provide(
      Disconnect.toLayer(({ id }) =>
        requestAs(token(), (client) => client.grants.revoke({ params: { id } })).pipe(
          Effect.provide(browserHttp),
          Effect.match({
            onSuccess: () => Message.Disconnected(),
            onFailure: (failure) =>
              Message.Refused({ reason: told(failure, "The app was not disconnected.") }),
          }),
        ),
      ),
    ),
  );
  const mounted = Effect.runFork(
    Effect.scoped(
      BrowserHost.mountEffect(component, {}, container, { head: false, onEmit: connect }).pipe(
        Effect.andThen(Effect.never),
      ),
    ),
  );
  return () => mounted.interruptUnsafe();
}
