import * as McpSchema from "effect/ai/McpSchema";
import { Digest, Mac } from "effect/crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Accounts, type Credential } from "../accounts/service.ts";
import { reaching, watching } from "../mcp/caller.ts";
import { SessionTools } from "../mcp/service.ts";
import * as Secrets from "../secrets.ts";
import { Sessions } from "../sessions/service.ts";
import { Settings } from "../settings/service.ts";
import { after, ago, now } from "../time.ts";
import { Vault } from "../vault/service.ts";
import { makeDelivery } from "./delivery.ts";
import { makeEndpoint, pinned } from "./endpoint.ts";
import { type Subscribed, type Subscribing, Subscriptions } from "./service.ts";
import { SubscriptionsStore } from "./store.ts";

const LEAST_TTL = Duration.minutes(1);
const USUAL_TTL = Duration.minutes(15);
/** One whose access was taken back is found out when it has something to send, or by then. */
const MOST_TTL = Duration.hours(1);
/** How long the secret before still signs, for what the endpoint checks with it. */
const ROTATES_FOR = Duration.minutes(5);
const MOST_OF_ONE = 100;

const ttl = (asked: number | null | undefined) => {
  if (asked === undefined) {
    return USUAL_TTL;
  }
  if (asked === null) {
    return MOST_TTL;
  }
  return Duration.clamp(Duration.millis(asked), { minimum: LEAST_TTL, maximum: MOST_TTL });
};

export const makeSubscriptions = Effect.fn("Subscriptions.make")(function* () {
  const store = yield* SubscriptionsStore;
  const accounts = yield* Accounts;
  const sessions = yield* Sessions;
  const { events } = yield* SessionTools;
  const vault = yield* Vault;
  const { mcpWebhooks } = yield* Settings;
  const digest = yield* Digest.Digest;
  const endpoint = yield* makeEndpoint();
  const { wake } = yield* makeDelivery(endpoint);

  const idOf = (credential: Credential, { filter, url }: Pick<Subscribing, "filter" | "url">) =>
    Secrets.hash(
      JSON.stringify([
        credential.kind,
        credential.id,
        url,
        filter.session_id,
        filter.tab ?? null,
        filter.kind ?? null,
      ]),
    ).pipe(
      Effect.map((hash) => `sub_${hash}`),
      Effect.provideService(Digest.Digest, digest),
    );

  const renew = Effect.fn("Subscriptions.renew")(function* (
    id: string,
    secret: string,
    expiresAt: Date,
  ) {
    const at = yield* now;
    const live = yield* store.find(id, at);
    if (Option.isNone(live)) {
      return Option.none<Subscribed>();
    }
    // A secret that does not open, as after the master key changed, is another one.
    const before = yield* vault.open(live.value.secret, id).pipe(
      Effect.asSome,
      Effect.catchTag("Unsealable", () => Effect.succeedNone),
    );
    const rotated = Option.contains(before, secret)
      ? null
      : { sealed: yield* vault.seal(secret, id), previousUntil: yield* after(ROTATES_FOR) };
    const renewed = yield* store.renew(id, { expiresAt, secret: rotated }, at);
    yield* wake;
    return Option.map(
      renewed,
      ({ cursor, lastDeliveryAt }): Subscribed => ({
        id,
        refreshBefore: expiresAt.toISOString(),
        cursor,
        // Whatever it missed is told to the endpoint, in its place among the events.
        truncated: false,
        deliveryStatus: {
          active: !live.value.suspended,
          lastDeliveryAt: lastDeliveryAt?.toISOString() ?? null,
          // Renewing tries again at once: what is told is how it went until now.
          lastError: live.value.lastError,
        },
      }),
    );
  });

  const subscribe = Effect.fn("Subscriptions.subscribe")(function* (
    credential: Credential,
    asked: Subscribing,
  ) {
    const { filter, url, secret } = asked;
    if (!mcpWebhooks.urls.has(url)) {
      return yield* new McpSchema.InvalidParams({ message: "delivery.url is not allowed" });
    }
    const caller = yield* watching(accounts.revalidate(credential));
    yield* reaching(sessions, caller, filter.session_id);
    const id = yield* idOf(credential, asked);
    const expiresAt = yield* after(ttl(asked.ttlMs));
    const renewed = yield* renew(id, secret, expiresAt);
    if (Option.isSome(renewed)) {
      return renewed.value;
    }
    if ((yield* store.count(credential, yield* now)) >= MOST_OF_ONE) {
      return yield* new McpSchema.ResourceExhausted({
        message: "Too many webhook subscriptions",
        data: { limit: "subscriptions", max: MOST_OF_ONE },
      });
    }
    const since = asked.maxAgeMs === undefined ? null : yield* ago(Duration.millis(asked.maxAgeMs));
    // The session says whether it has events, and still those after the cursor.
    const page = yield* events.poll(caller, filter, {
      cursor: asked.cursor,
      maxAgeMs: asked.maxAgeMs,
      maxEvents: 1,
    });
    const cursor = page.events.length > 0 ? asked.cursor : page.cursor;
    yield* endpoint
      .verify({ subscriptionId: id, url, secrets: [secret] })
      .pipe(
        Effect.catchTag("EndpointFailed", ({ problem, message }) =>
          Effect.fail(new McpSchema.CallbackEndpointError({ message, data: { reason: problem } })),
        ),
      );
    const { session_id: sessionId, ...rest } = filter;
    const inserted = yield* store.insert(
      {
        id,
        credentialKind: credential.kind,
        credentialId: credential.id,
        sessionId,
        filter: rest,
        url,
        secret: yield* vault.seal(secret, id),
        since,
        cursor,
        expiresAt,
      },
      yield* now,
    );
    if (!inserted) {
      // Somebody asked for the same meanwhile, here or of another control plane.
      return yield* Effect.flatMap(
        renew(id, secret, expiresAt),
        Option.match({
          onNone: () =>
            Effect.fail(new McpSchema.InternalError({ message: "The subscription ended" })),
          onSome: Effect.succeed,
        }),
      );
    }
    yield* wake;
    return {
      id,
      refreshBefore: expiresAt.toISOString(),
      cursor,
      truncated: page.truncated === true,
    };
  });

  const unsubscribe = Effect.fn("Subscriptions.unsubscribe")(function* (
    credential: Credential,
    asked: Pick<Subscribing, "filter" | "url">,
  ) {
    if (!(yield* store.remove(yield* idOf(credential, asked)))) {
      return yield* new McpSchema.NotFound({
        message: "No webhook subscription matches",
        data: { kind: "subscription" },
      });
    }
  });

  const heard = Effect.fn("Subscriptions.heard")(function* (sessionId: string, cursor: string) {
    if (mcpWebhooks.urls.size > 0 && (yield* store.heard(sessionId, cursor, yield* now))) {
      yield* wake;
    }
  });

  return Subscriptions.of({ subscribe, unsubscribe, heard });
});

export const layer = Layer.effect(Subscriptions, makeSubscriptions()).pipe(
  Layer.provide(Layer.unwrap(Effect.map(Settings, ({ mcpWebhooks }) => pinned(mcpWebhooks)))),
  Layer.provide(Mac.layerWebCrypto),
);
