import { CurrentAccount } from "@aperture-browser/control-api";
import { Deferred, Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import { Offline } from "./offline-view.ts";
import { mountSignIn } from "./sign-in-view.ts";
import { callAs, carry, requestAs } from "#/lib/api.ts";
import { browserHttp } from "#/lib/browser-http.ts";
import { notAnswering } from "#/lib/response.ts";
import { noteSignedIn, onSignChange, tellSigned } from "#/lib/sign.ts";
import { keepToken, token } from "#/lib/token.ts";

const Message = UiSchema.TaggedEnum({
  Check: {},
  Found: { account: CurrentAccount },
  SignedOut: {},
  Unanswered: {},
  ChangedTheme: { dark: Schema.Boolean },
});
const Events = UiSchema.TaggedEnum({ Authenticated: { account: CurrentAccount } });

const CheckAccount = Command.make("CheckConsoleAccount", { mode: "switch" }, () =>
  Effect.suspend(() => requestAs(token(), (client) => client.accounts.current())).pipe(
    Effect.provide(browserHttp),
    Effect.match({
      onSuccess: (account) => Message.Found({ account }),
      onFailure: (failure) => (notAnswering(failure) ? Message.Unanswered() : Message.SignedOut()),
    }),
  ),
);

const CheckLater = Command.make(
  "CheckConsoleAccountLater",
  { args: { delay: Schema.Number }, mode: "switch" },
  ({ delay }) => Effect.sleep(delay).pipe(Effect.as(Message.Check())),
);

export const validateConsoleToken = async (bearer: string) => {
  await callAs(bearer, (client) => client.accounts.current());
  await carry(bearer);
};

const ShowSignIn = Mount.makeStream("MountConsoleSignIn", {}, (element: HTMLDivElement) =>
  Stream.callback<typeof Message.Type>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        mountSignIn(element, {
          validateToken: validateConsoleToken,
          signedIn: (bearer) => {
            if (bearer === undefined) tellSigned("in");
            else keepToken(bearer);
            Queue.offerUnsafe(queue, Message.Check());
          },
        }),
      ),
      (dispose) => Effect.sync(dispose),
    ),
  ),
);

const changedAccount = Subscription.make("ConsoleAccountChange", [], () =>
  Stream.callback<typeof Message.Type>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        onSignChange(() => {
          Queue.offerUnsafe(queue, Message.Check());
        }),
      ),
      (dispose) => Effect.sync(dispose),
    ),
  ),
);

const Gate = Html.component({
  name: "ConsoleAccountGate",
  model: Schema.Struct({
    stage: Schema.Literals(["checking", "unanswered", "sign-in"]),
    dark: Schema.Boolean,
    delay: Schema.Number,
    asking: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  children: ($) => ({
    offline: Component.child(Offline, {
      props: { dark: $.model.dark, asking: $.model.asking },
      onEmit: { Retry: () => Message.Check() },
    }),
  }),
}).make({
  init: ($) =>
    $.set({ stage: "checking", dark: false, delay: 1000, asking: true }).run(CheckAccount.make()),
  subscriptions: () => [
    changedAccount,
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      Message.ChangedTheme({ dark }),
    ),
  ],
  update: {
    Check: ($) =>
      $.evolve({ asking: true }).run(Command.interrupt(CheckLater)).run(CheckAccount.make()),
    Found: ($, { account }) => $.set($.model).emit(Events.Authenticated({ account })),
    SignedOut: ($) => $.evolve({ stage: "sign-in", delay: 1000, asking: false }),
    Unanswered: ($) =>
      $.evolve({
        stage: "unanswered",
        delay: Math.min(30_000, $.model.delay * 2),
        asking: false,
      }).run(CheckLater.make({ delay: $.model.delay })),
    ChangedTheme: ($, { dark }) => $.evolve({ dark }),
  },
  view: (h, model) => {
    switch (model.stage) {
      case "checking":
        return h.div.attr("aria-busy", "true");
      case "sign-in":
        return h.div.attr("class", "aperture:h-full").onMount(ShowSignIn());
      case "unanswered":
        return h.children.offline();
    }
  },
});

export function openConsole(
  container: HTMLElement,
  openSigned: (account: typeof CurrentAccount.Type) => void,
) {
  const view = container.ownerDocument.defaultView;
  if (view === null) return;
  const gate = Effect.scoped(
    Effect.gen(function* () {
      const signed = yield* Deferred.make<typeof CurrentAccount.Type>();
      yield* BrowserHost.mountEffect(Gate, {}, container, {
        head: false,
        onEmit: ({ account }) => {
          Deferred.doneUnsafe(signed, Effect.succeed(account));
        },
      });
      return yield* Deferred.await(signed);
    }),
  );
  const leave = Stream.fromEventListener<PageTransitionEvent>(view, "pagehide").pipe(
    Stream.filter((event) => !event.persisted),
    Stream.runHead,
    Effect.as(null),
  );
  Effect.runFork(
    Effect.raceFirst(gate, leave).pipe(
      Effect.tap((account) =>
        Effect.sync(() => {
          if (account === null) return;
          noteSignedIn();
          openSigned(account);
        }),
      ),
    ),
  );
}
