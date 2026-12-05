import { Api } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

// Delegate dynamically so runtime `window.fetch` overrides are observed instead of
// Effect's `Context.Reference` memoizing the initial function reference on first use.
const liveFetch = Layer.succeed(FetchHttpClient.Fetch, (input, init) =>
  globalThis.fetch(input, init),
);

export const browserHttp = Layer.mergeAll(
  FetchHttpClient.layer.pipe(Layer.provide(liveFetch)),
  liveFetch,
  Layer.succeed(HttpClient.TracerPropagationEnabled, false),
);

export const consoleRuntime = ManagedRuntime.make(browserHttp);
consoleRuntime.runSync(Effect.void);

/** With no token, the browser's cookies say who asks: those of someone who signed in. */
export const consoleClient = (bearer: string | undefined) =>
  HttpApiClient.make(
    Api,
    bearer === undefined
      ? {}
      : { transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(bearer)) },
  );

/** The control plane's API as whoever holds a token has it. */
export type Client = Effect.Success<ReturnType<typeof consoleClient>>;
