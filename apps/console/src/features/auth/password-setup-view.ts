import { FirstAdminAwaited } from "@aperture-browser/control-api";
import { buttonVariants, inputClassName } from "@aperture-browser/ui/control-styles";
import { Effect, Redacted, Schema } from "effect";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import {
  AUTH_CARD,
  AUTH_FIELD,
  AUTH_FIELD_ERROR,
  AUTH_FRAME,
  AUTH_NOTE,
  FocusFirstField,
} from "./auth-view.ts";
import { Offline } from "./offline-view.ts";
import { notePasswordSet } from "./password-set.ts";
import { browserHttp, consoleClient } from "#/lib/browser-http.ts";
import { setPassword, signIn } from "#/lib/identity.ts";
import { told, Unanswered, unansweredBackoff, unansweredPause } from "#/lib/response.ts";
import { tellSigned } from "#/lib/sign-channel.ts";
import { all, atLeast, email, required } from "#/lib/validation.ts";

const Setup = UiSchema.TaggedEnum({
  FirstAdmin: {},
  Invite: { email: Schema.String },
});
const Field = Schema.Literals(["name", "email", "password"]);
const Secret = Schema.Redacted(Schema.String);
const Message = UiSchema.TaggedEnum({
  Retry: {},
  EditedName: { value: Schema.String },
  EditedEmail: { value: Schema.String },
  EditedPassword: { value: Secret },
  Submitted: {},
  Returned: {},
  Refused: { reason: Schema.String },
  ChangedTheme: { dark: Schema.Boolean },
});

class Awaited extends Query.Service<Awaited>()("console/FirstAdminAwaited", {
  success: FirstAdminAwaited,
  error: Schema.instanceOf(Unanswered),
  staleTime: "Infinity",
  refetchInterval: (result) =>
    result._tag === "Failure" ? unansweredPause(result.cause) : undefined,
}) {}

const RetryFirstAdmin = Command.make("RetryFirstAdmin", {}, () =>
  Awaited.invalidate().pipe(Effect.as(Component.noop)),
);

class MakePassword extends Command.Service<MakePassword>()("console/MakePassword", {
  args: { name: Schema.String, email: Schema.String, password: Secret },
  success: Message,
}) {}

const validateName = required("A name");
const validateEmail = all(required("An email"), email);
const validatePassword = atLeast(8, "A password");

const Events = UiSchema.TaggedEnum({ Finished: {} });

const PasswordSetup = Html.component({
  name: "ConsolePasswordSetup",
  props: Schema.Struct({ setup: Setup, hasToken: Schema.Boolean }),
  model: Schema.Struct({
    name: Schema.String,
    email: Schema.String,
    password: Secret,
    dark: Schema.Boolean,
    submitting: Schema.Boolean,
    errors: Schema.Struct({ name: Schema.String, email: Schema.String, password: Schema.String }),
  }),
  message: Message,
  events: Events,
  queries: { awaited: { query: Awaited, args: () => ({}) } },
  children: ($) => ({
    offline: Component.child(Offline, {
      props: { dark: $.model.dark, asking: false },
      onEmit: { Retry: () => Message.Retry() },
    }),
  }),
}).make({
  init: () => ({
    name: "",
    email: "",
    password: Redacted.make(""),
    dark: false,
    submitting: false,
    errors: { name: "", email: "", password: "" },
  }),
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      Message.ChangedTheme({ dark }),
    ),
  ],
  update: {
    Retry: ($) => $.run(RetryFirstAdmin.make()),
    EditedName: ($, { value }) =>
      $.evolve({ name: value, errors: { ...$.model.errors, name: "" } }),
    EditedEmail: ($, { value }) =>
      $.evolve({ email: value, errors: { ...$.model.errors, email: "" } }),
    EditedPassword: ($, { value }) =>
      $.evolve({ password: value, errors: { ...$.model.errors, password: "" } }),
    ChangedTheme: ($, { dark }) => $.evolve({ dark }),
    Refused: ($, { reason }) =>
      $.evolve({ submitting: false, errors: { ...$.model.errors, password: reason } }),
    Returned: ($) => $.set($.model).emit(Events.Finished()),
    Submitted: ($) => {
      if ($.model.submitting || !$.props.hasToken) return $.model;
      const { name, email, password } = $.model;
      const first = $.props.setup._tag === "FirstAdmin";
      const errors = {
        name: (first ? validateName({ value: name }) : undefined) ?? "",
        email: (first ? validateEmail({ value: email }) : undefined) ?? "",
        password: validatePassword({ value: Redacted.value(password) }) ?? "",
      };
      if (errors.name !== "" || errors.email !== "" || errors.password !== "") {
        return $.evolve({ errors });
      }
      return $.evolve({ errors, submitting: true }).run(
        MakePassword.make({ name: name.trim(), email: email.trim(), password }),
      );
    },
  },
  view: (h, model) => {
    const { setup, hasToken } = h.props;
    const first = setup._tag === "FirstAdmin";
    const title = first ? "Set up Aperture" : "Set your password";
    const awaited = h.queries.awaited;
    const refused = first && (!hasToken || (awaited._tag === "Success" && !awaited.value.awaited));
    const inviteEmail = first ? "" : setup.email;
    const field = (
      name: typeof Field.Type,
      label: string,
      type: string,
      autocomplete: string,
      value: string,
      edited: (value: string) => typeof Message.Type,
    ) => {
      const error =
        name === "password" && !hasToken
          ? "This link has no token in it. Ask for another."
          : model.errors[name];
      return h.label.attr("class", AUTH_FIELD).children(
        label,
        h.input
          .attr("class", inputClassName)
          .attr("name", name)
          .attr("type", type)
          .attr("autocomplete", autocomplete)
          .attr("aria-invalid", error === "" ? undefined : "true")
          .value(value)
          .on("input", ({ value }) => edited(value)),
        h.span.attr("data-slot", "field-error").attr("class", AUTH_FIELD_ERROR).children(error),
      );
    };
    if (first && awaited._tag === "Failure") return h.children.offline();
    return h.main
      .attr("class", `aperture-root ${model.dark ? "aperture-dark" : ""} ${AUTH_FRAME}`)
      .children(
        h.div.attr("data-app-window-titlebar", "over").attr("aria-hidden", "true"),
        first && awaited._tag !== "Success"
          ? null
          : h.form
              .attr("class", AUTH_CARD)
              .attr("data-console-first-admin", first ? (refused ? "refused" : "asked") : undefined)
              .attr("data-console-invite", first ? undefined : "")
              .attr("novalidate", "")
              .onMount(FocusFirstField())
              .on("submit", refused ? Message.Returned() : Message.Submitted(), {
                preventDefault: true,
              })
              .children(
                h.header
                  .attr(
                    "class",
                    "aperture:flex aperture:flex-col aperture:items-center aperture:gap-3",
                  )
                  .children(
                    h.img
                      .attr("src", "/icon.svg")
                      .attr("alt", "")
                      .attr("class", "aperture:size-10"),
                    h.h1
                      .attr(
                        "class",
                        "aperture:text-center aperture:text-base aperture:font-semibold",
                      )
                      .children(title),
                  ),
                refused
                  ? h.p
                      .attr("role", "status")
                      .attr("class", AUTH_NOTE)
                      .children(
                        hasToken
                          ? "This link is good no more: someone signs in here already."
                          : "This link has no token in it. Open the one the control plane logged.",
                      )
                  : [
                      ...(first
                        ? [
                            h.p
                              .attr("class", AUTH_NOTE)
                              .children("Nobody signs in here yet. You are the first admin."),
                            field("name", "Name", "text", "name", model.name, (value) =>
                              Message.EditedName({ value }),
                            ),
                            field("email", "Email", "email", "username", model.email, (value) =>
                              Message.EditedEmail({ value }),
                            ),
                          ]
                        : inviteEmail === ""
                          ? []
                          : [
                              h.p
                                .attr("data-console-invite-email", "")
                                .attr("class", `${AUTH_NOTE} aperture:wrap-anywhere`)
                                .children(inviteEmail),
                              h.input
                                .attr("type", "email")
                                .attr("name", "email")
                                .attr("autocomplete", "username")
                                .attr("readonly", "")
                                .attr("hidden", "")
                                .value(inviteEmail),
                            ]),
                      field(
                        "password",
                        first ? "Password" : "New password",
                        "password",
                        "new-password",
                        Redacted.value(model.password),
                        (value) => Message.EditedPassword({ value: Redacted.make(value) }),
                      ),
                    ],
                h.button
                  .attr("type", "submit")
                  .attr("class", buttonVariants())
                  .disabled(model.submitting || (!refused && !hasToken))
                  .children(refused ? "Sign in" : first ? "Make the first admin" : "Set password"),
              ),
      );
  },
});

export function mountPasswordSetup(
  container: HTMLElement,
  page: "setup" | "invite",
  finish: () => void,
) {
  const view = container.ownerDocument.defaultView;
  if (view === null) return;
  const fragment = new URLSearchParams(view.location.hash.slice(1));
  const token = fragment.get("token") ?? "";
  const setup =
    page === "setup" ? Setup.FirstAdmin() : Setup.Invite({ email: fragment.get("email") ?? "" });
  const first = setup._tag === "FirstAdmin";
  container.ownerDocument.title = first
    ? "Aperture | Set up Aperture"
    : "Aperture | Set your password";
  const request = consoleClient(undefined).pipe(Effect.provide(browserHttp));
  const backoff = unansweredBackoff();
  const component = PasswordSetup.pipe(
    Component.provide(
      Awaited.toLayer(() =>
        first
          ? request.pipe(
              Effect.flatMap((client) => client.firstAdmin.awaited()),
              Effect.mapError(backoff.next),
              Effect.tap(() => Effect.sync(backoff.reset)),
            )
          : Effect.succeed({ awaited: true }),
      ),
    ),
    Component.provide(
      MakePassword.toLayer(({ name, email, password }) => {
        const value = Redacted.value(password);
        const change = first
          ? request.pipe(
              Effect.flatMap((client) =>
                client.firstAdmin.create({ payload: { token, name, email, password: value } }),
              ),
              Effect.asVoid,
              Effect.mapError((error) => told(error, "The admin was not made.")),
            )
          : Effect.tryPromise({
              try: () => setPassword(token, value),
              catch: (error) => told(error, "The password was not set."),
            }).pipe(Effect.asVoid);
        const username = first ? email : setup.email;
        const sign =
          username === ""
            ? Effect.succeed(false)
            : Effect.tryPromise({
                try: () => signIn(username, value),
                catch: () => "sign-in-unavailable" as const,
              }).pipe(
                Effect.map((answer) => answer === "signed-in"),
                Effect.orElseSucceed(() => false),
              );
        return change.pipe(
          Effect.andThen(sign),
          Effect.tap((signed) =>
            Effect.sync(() => (signed ? tellSigned("in") : notePasswordSet())),
          ),
          Effect.match({
            onSuccess: () => Message.Returned(),
            onFailure: (reason) => Message.Refused({ reason }),
          }),
        );
      }),
    ),
  );
  const owner = Effect.runFork(
    Effect.scoped(
      BrowserHost.mountEffect(component, { setup, hasToken: token !== "" }, container, {
        head: false,
        onEmit: finish,
      }).pipe(Effect.andThen(Effect.never)),
    ),
  );
  return () => owner.interruptUnsafe();
}
