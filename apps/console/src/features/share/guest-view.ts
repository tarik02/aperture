import { runWorkbench } from "@aperture-browser/session-ui";
import { readWorkbenchTheme } from "@aperture-browser/session-ui/appearance";
import { buttonVariants, inputClassName } from "@aperture-browser/ui/control-styles";
import { Cause, Effect, Option, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import { LinkRefused, requestLink, Told } from "./guest.ts";
import { browserHttp } from "#/lib/browser-http.ts";
import { Offline } from "#/features/auth/offline-view.ts";
import { Unanswered, unansweredBackoff, unansweredPause } from "#/lib/response.ts";

const Message = UiSchema.TaggedEnum({
  Retry: {},
  ChangedTheme: { dark: Schema.Boolean },
  OpenedNameEditor: {},
  ClosedNameEditor: {},
  EditedName: { value: Schema.String },
  SubmittedName: {},
  SentName: { link: Told },
  RefusedName: { reason: Schema.String },
});

const WORKBENCH =
  "aperture:relative aperture:flex aperture:h-full aperture:min-h-0 aperture:flex-1 aperture:flex-col";

class ShareLink extends Query.Service<ShareLink>()("guest/ShareLink", {
  success: Told,
  error: Schema.Union([Schema.instanceOf(LinkRefused), Schema.instanceOf(Unanswered)]),
  staleTime: 0,
  refetchInterval: (result) => {
    if (result._tag === "Success") return "10 seconds";
    return unansweredPause(result.cause);
  },
}) {}

const RetryLink = Command.make("RetryGuestLink", {}, () =>
  ShareLink.invalidate().pipe(Effect.as(Component.noop)),
);

class RenameGuest extends Command.Service<RenameGuest>()("guest/Rename", {
  args: { name: Schema.String },
  success: Message,
  writes: (result) => (result._tag === "SentName" ? [ShareLink.set({}, result.link)] : []),
}) {}

const MountedGuestSession = Mount.makeStream(
  "GuestWorkbench",
  { args: { path: Schema.String, name: Schema.String, tab: Schema.NullOr(Schema.Number) } },
  (container: HTMLDivElement, { path, name, tab }) =>
    Stream.callback<typeof Message.Type>((queue) =>
      runWorkbench(
        container,
        { url: path, name, tab: tab ?? undefined },
        {
          fit: true,
          theme: readWorkbenchTheme(null),
          onlyTab: tab ?? undefined,
          onSession: (session) => {
            const view = container.ownerDocument.defaultView;
            if (view !== null) view.apertureSession = session ?? undefined;
          },
          onRename: () => {
            Queue.offerUnsafe(queue, Message.OpenedNameEditor());
          },
        },
      ),
    ),
);

const Guest = Html.component({
  name: "Guest",
  model: Schema.Struct({
    dark: Schema.Boolean,
    editingName: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    nameError: Schema.String,
  }),
  message: Message,
  queries: { link: { query: ShareLink, args: () => ({}) } },
  children: ($) => ({
    offline: Component.child(Offline, {
      props: { dark: $.model.dark, asking: false },
      onEmit: { Retry: () => Message.Retry() },
    }),
  }),
}).make({
  init: () => ({ dark: false, editingName: null, saving: false, nameError: "" }),
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      Message.ChangedTheme({ dark }),
    ),
  ],
  update: {
    Retry: ($) => $.run(RetryLink.make()),
    ChangedTheme: ($, { dark }) => $.evolve({ dark }),
    OpenedNameEditor: ($) =>
      Option.match(AsyncResult.value($.queries.link), {
        onSome: (link) => $.evolve({ editingName: link.name, nameError: "" }),
        onNone: () => $.model,
      }),
    ClosedNameEditor: ($) => ($.model.saving ? $.model : $.evolve({ editingName: null })),
    EditedName: ($, { value }) => $.evolve({ editingName: value, nameError: "" }),
    SubmittedName: ($) => {
      if ($.model.saving || $.model.editingName === null) return $.model;
      const name = $.model.editingName.trim();
      return name.length === 0 || name.length > 40
        ? $.evolve({ nameError: "Enter a name of 1–40 characters." })
        : $.evolve({ saving: true, nameError: "" }).run(RenameGuest.make({ name }));
    },
    SentName: ($) => $.evolve({ saving: false, editingName: null }),
    RefusedName: ($, { reason }) => $.evolve({ saving: false, nameError: reason }),
  },
  view: (h, model) => {
    const result = h.queries.link;
    const link = Option.getOrUndefined(AsyncResult.value(result));
    const refusal =
      result._tag === "Failure"
        ? Option.getOrUndefined(Cause.findErrorOption(result.cause))
        : undefined;
    const said = (note: string, message: string) =>
      h.main
        .attr("data-console-guest", note)
        .attr(
          "class",
          "aperture-root aperture:grid aperture:h-full aperture:place-items-center aperture:p-4",
        )
        .children(
          h.section
            .attr(
              "class",
              "aperture:w-full aperture:max-w-sm aperture:rounded-xl aperture:border aperture:bg-card aperture:p-6 aperture:shadow-sm",
            )
            .children(
              h.h1
                .attr("class", "aperture:text-lg aperture:font-semibold")
                .children("Shared session"),
              h.p
                .attr("class", "aperture:mt-2 aperture:text-sm aperture:text-muted-foreground")
                .children(message),
            ),
        );
    if (refusal instanceof LinkRefused) return said("refused", refusal.message);
    if (link === undefined) {
      return refusal instanceof Unanswered
        ? h.children.offline()
        : said("connecting", "Opening shared session…");
    }
    if (!link.running || link.path === null)
      return said("resting", "The session is not running right now. It is shown once it is.");
    return h.main
      .attr("data-console-guest", "session")
      .attr("data-console-guest-tab", link.tab === null ? undefined : String(link.tab))
      .attr(
        "class",
        "aperture-root aperture:flex aperture:h-full aperture:min-h-0 aperture:flex-col",
      )
      .children(
        h.div
          .key(JSON.stringify([link.path, link.name, link.tab]))
          .attr("class", WORKBENCH)
          .onMount(MountedGuestSession({ path: link.path, name: link.name, tab: link.tab })),
        model.editingName === null
          ? null
          : h.dialog
              .modal(true)
              .attr("data-slot", "dialog-content")
              .attr("aria-label", "Your name")
              .attr(
                "class",
                "aperture:m-auto aperture:w-[min(90vw,24rem)] aperture:rounded-xl aperture:border aperture:bg-background aperture:p-5 aperture:text-foreground aperture:shadow-lg aperture:backdrop:bg-black/40",
              )
              .children(
                h.form
                  .attr("data-console-guest-name", "")
                  .on("submit", Message.SubmittedName(), { preventDefault: true })
                  .children(
                    h.h2
                      .attr("class", "aperture:mb-3 aperture:font-semibold")
                      .children("Your name"),
                    h.input
                      .attr("class", inputClassName)
                      .attr("name", "name")
                      .attr("aria-label", "What the others see you as")
                      .attr("autocomplete", "name")
                      .attr("maxlength", "40")
                      .attr("autofocus", "")
                      .value(model.editingName)
                      .on("input", ({ value }) => Message.EditedName({ value })),
                    model.nameError === ""
                      ? null
                      : h.p.attr("role", "alert").children(model.nameError),
                    h.div
                      .attr(
                        "class",
                        "aperture:mt-4 aperture:flex aperture:justify-end aperture:gap-2",
                      )
                      .children(
                        h.button
                          .attr("type", "button")
                          .attr("class", buttonVariants({ variant: "outline" }))
                          .disabled(model.saving)
                          .on("click", Message.ClosedNameEditor())
                          .children("Cancel"),
                        h.button
                          .attr("type", "submit")
                          .attr("class", buttonVariants())
                          .disabled(model.saving)
                          .children(model.saving ? "Saving…" : "Save"),
                      ),
                  ),
              ),
      );
  },
});

export function mountGuest(container: HTMLElement, shareId: string) {
  const view = container.ownerDocument.defaultView;
  if (view === null) return;
  const secret = view.location.hash.slice(1) || undefined;
  if (view.location.hash !== "")
    view.history.replaceState(null, "", view.location.pathname + view.location.search);
  container.ownerDocument.title = "Shared session";
  const backoff = unansweredBackoff();
  const request = requestLink(shareId, { token: secret }).pipe(
    Effect.catchTag("Unanswered", () => Effect.fail(backoff.next())),
    Effect.tap(() => Effect.sync(backoff.reset)),
    Effect.provide(browserHttp),
  );
  const component = Guest.pipe(
    Component.provide(ShareLink.toLayer(() => request)),
    Component.provide(
      RenameGuest.toLayer(({ name }) =>
        requestLink(shareId, { token: secret, name }).pipe(
          Effect.provide(browserHttp),
          Effect.match({
            onSuccess: (link) => Message.SentName({ link }),
            onFailure: (failure) => Message.RefusedName({ reason: failure.message }),
          }),
        ),
      ),
    ),
  );
  const leave = Stream.fromEventListener<PageTransitionEvent>(view, "pagehide").pipe(
    Stream.filter((event) => !event.persisted),
    Stream.runHead,
  );
  const guest = Effect.scoped(
    BrowserHost.mountEffect(component, {}, container, { head: false }).pipe(
      Effect.andThen(Effect.never),
    ),
  );
  const owner = Effect.runFork(Effect.raceFirst(guest, leave));
  return () => owner.interruptUnsafe();
}
