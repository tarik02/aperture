import { buttonVariants, inputClassName } from "@aperture-browser/ui/control-styles";
import { Cause, Effect, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import { OTPField } from "effect/ui/kit";
import {
  AUTH_CARD,
  authMark,
  AUTH_FIELD,
  AUTH_FIELD_ERROR,
  AUTH_FRAME,
  FocusFirstField,
} from "./auth-view.ts";
import { Offline } from "./offline-view.ts";
import { takePasswordSet } from "./password-set.ts";
import { continueWith, refusal } from "./sso.ts";
import { providerMark } from "#/features/provider/provider-marks.ts";
import { browserHttp, consoleClient } from "#/lib/browser-http.ts";
import {
  calledOff,
  giveBackupCode,
  giveCode,
  passkeysOffered,
  passkeysSupported,
  signIn,
  signInWithPasskey,
  stopAsking,
} from "#/lib/identity.ts";
import { told, Unanswered, unansweredBackoff, unansweredPause } from "#/lib/response.ts";

const Secret = Schema.Redacted(Schema.String);
const Way = Schema.Literals(["password", "token", "code", "backup-code"]);
const Proof = UiSchema.TaggedEnum({
  Password: { email: Schema.String, password: Secret },
  Token: { token: Secret },
  Code: { code: Secret, backup: Schema.Boolean },
  Provider: { id: Schema.String },
});
const Message = UiSchema.TaggedEnum({
  Retry: {},
  ChoseWay: { way: Way },
  EditedEmail: { value: Schema.String },
  EditedSecret: { value: Secret },
  Submitted: {},
  ChoseProvider: { id: Schema.String },
  ChosePasskey: {},
  NeedsCode: {},
  SignedIn: {},
  Refused: { reason: Schema.String },
  EndedPasskey: {},
  ChangedTheme: { dark: Schema.Boolean },
});

class Providers extends Query.Service<Providers>()("console/Providers", {
  success: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      icon: Schema.NullOr(Schema.String),
    }),
  ),
  error: Schema.instanceOf(Unanswered),
  staleTime: "Infinity",
  refetchInterval: (result) =>
    result._tag === "Failure" ? unansweredPause(result.cause) : undefined,
}) {}

const RetryProviders = Command.make("RetrySignInProviders", {}, () =>
  Providers.invalidate().pipe(Effect.as(Component.noop)),
);

class Authenticate extends Command.Service<Authenticate>()("console/Authenticate", {
  args: { proof: Proof },
  success: Message,
}) {}

class Passkey extends Command.Service<Passkey>()("console/Passkey", {
  args: { offered: Schema.Boolean },
  mode: "switch",
  success: Message,
}) {}

const EMPTY = Redacted.make("");
const refusalText = (error: unknown) => told(error, "You were not signed in.");
const SignIn = Html.component({
  name: "ConsoleSignIn",
  props: Schema.Struct({
    passwordSet: Schema.Boolean,
    passkey: Schema.Boolean,
    autofill: Schema.Boolean,
    providerError: Schema.String,
  }),
  model: Schema.Struct({
    way: Way,
    email: Schema.String,
    secret: Secret,
    working: Schema.Boolean,
    dark: Schema.Boolean,
    error: Schema.String,
    emailError: Schema.String,
    secretError: Schema.String,
  }),
  message: Message,
  queries: { providers: { query: Providers, args: () => ({}) } },
  children: ($) => ({
    offline: Component.child(Offline, {
      props: { dark: $.model.dark, asking: false },
      onEmit: { Retry: () => Message.Retry() },
    }),
  }),
}).make({
  init: ($) => {
    const initial = $.set({
      way: "password",
      email: "",
      secret: EMPTY,
      working: false,
      dark: false,
      error: $.props.providerError,
      emailError: "",
      secretError: "",
    });
    return $.props.autofill ? initial.run(Passkey.make({ offered: true })) : initial;
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      Message.ChangedTheme({ dark }),
    ),
  ],
  update: {
    Retry: ($) => $.run(RetryProviders.make()),
    ChangedTheme: ($, { dark }) => $.evolve({ dark }),
    ChoseWay: ($, { way }) =>
      $.model.working
        ? $.model
        : $.evolve({ way, secret: EMPTY, error: "", emailError: "", secretError: "" }).run(
            Command.interrupt(Passkey),
          ),
    EditedEmail: ($, { value }) => $.evolve({ email: value, emailError: "" }),
    EditedSecret: ($, { value }) => $.evolve({ secret: value, secretError: "" }),
    Submitted: ($) => {
      const { working, way, email, secret } = $.model;
      const value = Redacted.value(secret);
      if (working) return $.model;
      const emailError =
        way !== "password"
          ? ""
          : email.trim() === ""
            ? "An email is required."
            : /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email.trim())
              ? ""
              : "Enter a valid email address.";
      const secretError =
        value.trim() !== ""
          ? ""
          : way === "password"
            ? "A password is required."
            : way === "token"
              ? "An API token is required."
              : "A code is required.";
      if (emailError !== "" || secretError !== "") return $.evolve({ emailError, secretError });
      const proof =
        way === "password"
          ? Proof.Password({ email: email.trim(), password: secret })
          : way === "token"
            ? Proof.Token({ token: Redacted.make(value.trim()) })
            : Proof.Code({ code: Redacted.make(value.trim()), backup: way === "backup-code" });
      return $.evolve({ working: true, error: "", emailError: "", secretError: "" })
        .run(Command.interrupt(Passkey))
        .run(Authenticate.make({ proof }));
    },
    ChoseProvider: ($, { id }) =>
      $.evolve({ working: true, error: "" })
        .run(Command.interrupt(Passkey))
        .run(Authenticate.make({ proof: Proof.Provider({ id }) })),
    ChosePasskey: ($) =>
      $.evolve({ working: true, error: "" }).run(Passkey.make({ offered: false })),
    EndedPasskey: ($) => $.evolve({ working: false }),
    NeedsCode: ($) => $.evolve({ way: "code", secret: EMPTY, working: false }),
    Refused: ($, { reason }) =>
      $.evolve({
        working: false,
        error: reason,
        secret: $.model.way === "code" || $.model.way === "backup-code" ? EMPTY : $.model.secret,
      }),
    SignedIn: ($) => $.evolve({ working: false, secret: EMPTY }),
  },
  view: (h, model) => {
    const { working, way, secret, email, error } = model;
    const providers = h.queries.providers;
    const list = Option.getOrElse(AsyncResult.value(providers), () => []);
    const button = (text: string, message: typeof Message.Type) =>
      h.button
        .attr("type", "button")
        .attr("class", buttonVariants({ variant: "link" }))
        .disabled(working)
        .on("click", message)
        .children(text);
    const field = (
      label: string,
      field: string,
      type: string,
      autocomplete: string,
      value: string,
    ) => {
      const validation = field === "email" ? model.emailError : model.secretError;
      return h.label.attr("class", AUTH_FIELD).children(
        label,
        h.input
          .attr("class", inputClassName)
          .attr("name", field)
          .attr("type", type)
          .attr("autocomplete", autocomplete)
          .attr("aria-invalid", validation === "" ? undefined : "true")
          .value(value)
          .disabled(working)
          .on("input", ({ value }) =>
            field === "email"
              ? Message.EditedEmail({ value })
              : Message.EditedSecret({ value: Redacted.make(value) }),
          ),
        h.span
          .attr("data-slot", "field-error")
          .attr("class", AUTH_FIELD_ERROR)
          .children(validation),
      );
    };
    const notAnswering = providers._tag === "Failure" && Cause.hasFails(providers.cause);
    if (notAnswering) return h.children.offline();
    return h.main
      .attr("class", `aperture-root ${model.dark ? "aperture-dark" : ""} ${AUTH_FRAME}`)
      .children(
        h.div.attr("data-app-window-titlebar", "over").attr("aria-hidden", "true"),
        !AsyncResult.isSuccess(providers)
          ? null
          : h.form
              .attr("class", AUTH_CARD)
              .key(way)
              .onMount(FocusFirstField())
              .attr("data-console-sign-in", way)
              .attr("novalidate", "")
              .on("submit", Message.Submitted(), { preventDefault: true })
              .children(
                h.header
                  .attr(
                    "class",
                    "aperture:flex aperture:flex-col aperture:items-center aperture:gap-3",
                  )
                  .children(
                    authMark(),
                    h.h1
                      .attr(
                        "class",
                        "aperture:text-center aperture:text-base aperture:font-semibold",
                      )
                      .children(
                        way === "code" || way === "backup-code"
                          ? "Two-factor sign-in"
                          : "Sign in to Aperture",
                      ),
                  ),
                way === "password" && h.props.passwordSet
                  ? h.p
                      .attr("role", "status")
                      .attr("data-console-password-set", "")
                      .children("Your password is set. Sign in with it.")
                  : null,
                way === "password"
                  ? [
                      field("Email", "email", "email", "username webauthn", email),
                      field(
                        "Password",
                        "password",
                        "password",
                        "current-password",
                        Redacted.value(secret),
                      ),
                    ]
                  : way === "token"
                    ? field("API token", "token", "password", "off", Redacted.value(secret))
                    : way === "backup-code"
                      ? field("Backup code", "code", "text", "off", Redacted.value(secret))
                      : OTPField(h, {
                          props: { value: secret, length: 6, name: "code", disabled: working },
                          onEmit: {
                            Updated: ({ value }) => Message.EditedSecret({ value }),
                            Completed: () => (working ? undefined : Message.Submitted()),
                            Rejected: () => undefined,
                          },
                          view: (otp) =>
                            otp
                              .root(
                                h.div
                                  .attr("class", "aperture:flex aperture:gap-1")
                                  .attr("aria-label", "Code from your authenticator"),
                              )
                              .children(
                                Array.from({ length: otp.length }, (_, index) =>
                                  otp.input({
                                    element: h.input
                                      .attr("class", `${inputClassName} aperture:text-center`)
                                      .attr(
                                        "aria-label",
                                        index === 0
                                          ? "Code from your authenticator"
                                          : `Digit ${index + 1}`,
                                      ),
                                    index,
                                  }),
                                ),
                              ),
                        }),
                error === ""
                  ? null
                  : h.p
                      .attr("role", "alert")
                      .attr(
                        "data-console-sso-refused",
                        error === h.props.providerError ? "" : undefined,
                      )
                      .attr("class", "aperture:text-sm aperture:text-destructive")
                      .children(error),
                h.button
                  .attr("type", "submit")
                  .attr("class", buttonVariants())
                  .disabled(working)
                  .children("Sign in"),
                way === "password" && h.props.passkey
                  ? h.button
                      .attr("type", "button")
                      .attr("class", buttonVariants({ variant: "outline" }))
                      .attr("data-console-sign-in-passkey", "")
                      .disabled(working)
                      .on("click", Message.ChosePasskey())
                      .children("Sign in with a passkey")
                  : null,
                way !== "password"
                  ? null
                  : list.map((provider) => {
                      const mark = providerMark(provider.icon);
                      return h.button
                        .key(provider.id)
                        .attr("type", "button")
                        .attr("class", buttonVariants({ variant: "outline" }))
                        .attr("data-console-sso", provider.id)
                        .disabled(working)
                        .on("click", Message.ChoseProvider({ id: provider.id }))
                        .children(
                          mark === undefined
                            ? null
                            : h.span
                                .attr("aria-hidden", "true")
                                .attr("data-provider-mark", provider.icon ?? "")
                                .attr(
                                  "class",
                                  "aperture:inline-block aperture:size-4 aperture:shrink-0 aperture:bg-current",
                                )
                                .attr("style", `mask:url("${mark}") center / contain no-repeat`),
                          `Continue with ${provider.name}`,
                        );
                    }),
                way === "password"
                  ? button("Use an API token", Message.ChoseWay({ way: "token" })).attr(
                      "data-console-sign-in-way",
                      "",
                    )
                  : way === "token"
                    ? button("Use a password", Message.ChoseWay({ way: "password" })).attr(
                        "data-console-sign-in-way",
                        "",
                      )
                    : h.div
                        .attr("class", "aperture:flex aperture:justify-center aperture:gap-3")
                        .children(
                          button(
                            way === "code" ? "Use a backup code" : "Use the authenticator",
                            Message.ChoseWay({ way: way === "code" ? "backup-code" : "code" }),
                          ).attr("data-console-sign-in-way", ""),
                          button("Start over", Message.ChoseWay({ way: "password" })),
                        ),
              ),
      );
  },
});

export interface SignInOptions {
  readonly validateToken: (token: string) => Promise<void>;
  readonly signedIn: (token: string | undefined) => void;
}

export function mountSignIn(container: HTMLElement, options: SignInOptions) {
  const fail = (failure: unknown) => Message.Refused({ reason: refusalText(failure) });
  const signed = (token?: string): Effect.Effect<typeof Message.Type> =>
    Effect.sync(() => options.signedIn(token)).pipe(Effect.as(Message.SignedIn()));
  const refused = refusal();
  if (refused !== undefined) history.replaceState(null, "", refused.without);
  const backoff = unansweredBackoff();
  const component = SignIn.pipe(
    Component.provide(
      Providers.toLayer(() =>
        consoleClient(undefined).pipe(
          Effect.flatMap((client) => client.signIn.providers()),
          Effect.mapError(backoff.next),
          Effect.tap(() => Effect.sync(backoff.reset)),
          Effect.provide(browserHttp),
        ),
      ),
    ),
    Component.provide(
      Authenticate.toLayer(({ proof }) => {
        switch (proof._tag) {
          case "Password":
            return Effect.tryPromise({
              try: () => signIn(proof.email, Redacted.value(proof.password)),
              catch: fail,
            }).pipe(
              Effect.flatMap((answer) =>
                answer === "second-factor" ? Effect.succeed(Message.NeedsCode()) : signed(),
              ),
              Effect.catch(Effect.succeed),
            );
          case "Token": {
            const token = Redacted.value(proof.token);
            return Effect.tryPromise({ try: () => options.validateToken(token), catch: fail }).pipe(
              Effect.andThen(signed(token)),
              Effect.catch(Effect.succeed),
            );
          }
          case "Code":
            return Effect.tryPromise({
              try: () => (proof.backup ? giveBackupCode : giveCode)(Redacted.value(proof.code)),
              catch: fail,
            }).pipe(Effect.andThen(signed()), Effect.catch(Effect.succeed));
          case "Provider":
            return Effect.tryPromise({ try: () => continueWith(proof.id), catch: fail }).pipe(
              Effect.as(Message.SignedIn()),
              Effect.catch(Effect.succeed),
            );
        }
      }),
    ),
    Component.provide(
      Passkey.toLayer(({ offered }) =>
        Effect.tryPromise({
          try: async () => {
            if (offered && !(await passkeysOffered())) return "not-signed-in";
            return signInWithPasskey(offered);
          },
          catch: (cause) => (calledOff(cause) ? Message.EndedPasskey() : fail(cause)),
        }).pipe(
          Effect.flatMap((answer) =>
            answer === "signed-in" ? signed() : Effect.succeed(Message.EndedPasskey()),
          ),
          Effect.catch(Effect.succeed),
          Effect.onInterrupt(() => Effect.sync(stopAsking)),
        ),
      ),
    ),
  );
  const owner = Effect.runFork(
    Effect.scoped(
      BrowserHost.mountEffect(
        component,
        {
          passwordSet: takePasswordSet(),
          passkey: passkeysSupported(),
          autofill: passkeysSupported(),
          providerError: refused?.message ?? "",
        },
        container,
        { head: false },
      ).pipe(Effect.andThen(Effect.never)),
    ),
  );
  return () => owner.interruptUnsafe();
}
