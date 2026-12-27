import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Mac, SecureRandom } from "effect/crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Secrets from "../secrets.ts";
import type { WebhookDestinations } from "../settings/service.ts";
import { now } from "../time.ts";
import { EndpointProblem } from "./schemas.ts";

const ANSWERED_WITHIN = Duration.seconds(10);
const SECRET_PREFIX = "whsec_";
const CHALLENGE_BYTES = 32;
/** What an endpoint says of a message that it is not to be sent again: gone, too large. */
const UNWANTED: ReadonlyArray<number> = [410, 413];

/** The endpoint did not take a message, or does not want this one. */
export class EndpointFailed extends Schema.TaggedError<EndpointFailed>()("EndpointFailed", {
  problem: EndpointProblem,
  unwanted: Schema.Boolean,
}) {
  override get message() {
    return `the callback endpoint did not take a message: ${this.problem}`;
  }
}

const failed = (problem: EndpointProblem) => new EndpointFailed({ problem, unwanted: false });

/** What Standard Webhooks signs with: 24 to 64 random bytes, written as base64. */
const bytesOf = (secret: string) => Base64.decode(secret.slice(SECRET_PREFIX.length));

export const Secret = Schema.String.check(
  Schema.makeFilter(
    (secret) => {
      const bytes = bytesOf(secret);
      return (
        secret.startsWith(SECRET_PREFIX) &&
        Result.isSuccess(bytes) &&
        bytes.success.length >= 24 &&
        bytes.success.length <= 64
      );
    },
    { message: "a secret is whsec_ and the base64 of 24 to 64 random bytes" },
  ),
);

/** A message's own, and of nothing it says: an endpoint knows by it what it had before. */
export const messageId = (type: "event" | "gap" | "terminated" | "verification") =>
  Secrets.make(`msg_${type}`);

const Echo = Schema.Struct({ challenge: Schema.String });

export interface Message {
  readonly subscriptionId: string;
  readonly url: string;
  /** What signs it: more than one while a secret takes over from another. */
  readonly secrets: ReadonlyArray<string>;
  /** The same each time the message is sent, for the endpoint to know it by. */
  readonly id: string;
  readonly body: object;
}

/** Sends signed messages to the endpoints of webhook subscriptions. */
export const makeEndpoint = Effect.fn("Endpoint.make")(function* () {
  // The rest of an answer nobody reads is not waited for.
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.withScope,
    HttpClient.filterStatusOk,
  );
  const mac = yield* Mac.Mac;
  const random = yield* SecureRandom.SecureRandom;

  const post = Effect.fn("Endpoint.post")(function* (message: Message) {
    const body = JSON.stringify(message.body);
    const timestamp = Math.floor((yield* now).getTime() / 1000);
    const signed = new TextEncoder().encode(`${message.id}.${timestamp}.${body}`);
    const signatures = yield* Effect.forEach(message.secrets, (secret) =>
      Effect.fromResult(bytesOf(secret)).pipe(
        Effect.flatMap((bytes) => Mac.key(Mac.hmacSha256, bytes)),
        Effect.flatMap((key) => mac.sign(key, signed)),
        Effect.map((tag) => `v1,${Base64.encode(tag)}`),
        // Only secrets that were read as such are kept.
        Effect.orDie,
      ),
    );
    return yield* client
      .execute(
        HttpClientRequest.post(message.url).pipe(
          HttpClientRequest.setHeaders({
            "webhook-id": message.id,
            "webhook-timestamp": String(timestamp),
            "webhook-signature": signatures.join(" "),
            "x-mcp-subscription-id": message.subscriptionId,
          }),
          HttpClientRequest.bodyText(body, "application/json"),
        ),
      )
      .pipe(
        // The endpoint is somebody else's: what this program traces stays here.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.catchReason("HttpClientError", "StatusCodeError", ({ response: { status } }) =>
          Effect.fail(
            new EndpointFailed({
              problem: status >= 500 ? "http_5xx" : "http_4xx",
              unwanted: UNWANTED.includes(status),
            }),
          ),
        ),
        Effect.catchTag("HttpClientError", (error) =>
          Effect.logWarning("a callback endpoint is not reached", error).pipe(
            Effect.andThen(Effect.fail(failed("connection_refused"))),
          ),
        ),
      );
  });

  const answered = Effect.timeoutOrElse({
    duration: ANSWERED_WITHIN,
    orElse: () => Effect.fail(failed("timeout")),
  });

  const send = Effect.fn("Endpoint.send")(function* (message: Message) {
    yield* post(message).pipe(answered, Effect.scoped);
  });

  /** Whoever is at the address has to say that they want what is sent there. */
  const verify = Effect.fn("Endpoint.verify")(function* (to: Omit<Message, "id" | "body">) {
    const challenge = Base64Url.encode(yield* random.randomBytes(CHALLENGE_BYTES));
    const echo = yield* post({
      ...to,
      id: yield* messageId("verification").pipe(
        Effect.provideService(SecureRandom.SecureRandom, random),
      ),
      body: { type: "verification", challenge },
    }).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Echo)),
      Effect.catchTag(["HttpClientError", "SchemaError"], () =>
        Effect.fail(failed("challenge_failed")),
      ),
      answered,
      Effect.scoped,
    );
    if (!Secrets.same(echo.challenge, challenge)) {
      return yield* failed("challenge_failed");
    }
  });

  return { send, verify };
});

export type Endpoint = Effect.Success<ReturnType<typeof makeEndpoint>>;

/**
 * A client that connects to the address the settings give a host and to no other, whatever
 * the host's name resolves to. TLS is still for the name, and no redirect is followed.
 */
export const pinned = ({ pins }: WebhookDestinations): Layer.Layer<HttpClient.HttpClient> =>
  NodeHttpClient.layerNodeHttpOptions({
    rejectUnauthorized: true,
    lookup(host, options, done) {
      const pin = pins.get(host);
      if (!pin) {
        return done(new Error("No webhook address"), []);
      }
      const address = NetAddress.formatIp(pin);
      if (options.all) {
        return done(null, [{ address, family: 4 }]);
      }
      done(null, address, 4);
    },
  });
