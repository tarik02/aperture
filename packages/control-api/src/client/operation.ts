import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import type * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Simplify } from "effect/Types";
import { Api } from "../api.ts";
import type { Page } from "../envelope.ts";

const makeClient = (httpClient: HttpClient.HttpClient) =>
  HttpApiClient.makeWith(Api, { httpClient });

/** Every route of the API, as `HttpApiClient` makes it of one `HttpClient`. */
type Routes = Effect.Success<ReturnType<typeof makeClient>>;

export interface ControlClientOptions {
  /** Where the control plane is reached, as `https://aperture.example.com`; left out, here. */
  readonly baseUrl?: string | undefined;
  /** An account's API token, or an access token an app was given over OAuth. Left out, none. */
  readonly token?: string | undefined;
}

/**
 * The control plane as the operations reach it: what sends their requests, made once. Each
 * operation asks for it, so where they go and whose token they carry is said in one place.
 */
export class ControlClient extends Context.Service<ControlClient, Routes>()(
  "@aperture-browser/control-api/ControlClient",
) {
  /** The client of the `HttpClient` there is, sending to `baseUrl` with `token`. */
  static readonly layer = (options: ControlClientOptions = {}) =>
    Layer.effect(
      ControlClient,
      Effect.flatMap(Effect.service(HttpClient.HttpClient), (http) =>
        makeClient(
          http.pipe(
            HttpClient.mapRequest((request) => {
              const based =
                options.baseUrl === undefined
                  ? request
                  : HttpClientRequest.prependUrl(request, options.baseUrl);
              return options.token === undefined
                ? based
                : HttpClientRequest.bearerToken(based, options.token);
            }),
          ),
        ),
      ),
    );
}

type Groups = Exclude<keyof Routes, symbol>;

type Call = (...args: ReadonlyArray<never>) => Effect.Effect<unknown, unknown, unknown>;

type ApiGroups = typeof Api extends HttpApi.HttpApi<infer _Id, infer G> ? G : never;

/** The endpoint a route of a group is. */
type EndpointOf<G extends string, O extends PropertyKey> = Extract<
  ApiGroups,
  { readonly identifier: G }
>["endpoints"] extends infer Endpoints
  ? O extends keyof Endpoints
    ? Extract<Endpoints[O], HttpApiEndpoint.ConstraintRequest>
    : never
  : never;

/**
 * What an operation of a route is: its request, and what `HttpApiClient` answers it with
 * where only what is decoded is asked for, with the client it needs asked for.
 */
export type Operation<Endpoint extends HttpApiEndpoint.ConstraintRequest> = (
  request: Simplify<
    HttpApiEndpoint.ClientRequest<
      Endpoint["~Params"],
      Endpoint["~Query"],
      Endpoint["~Payload"],
      Endpoint["~Headers"],
      "decoded-only",
      never
    >
  >,
) => Effect.Effect<
  HttpApiClient.SuccessType<Endpoint["~Success"]>,
  | HttpApiMiddleware.Error<Endpoint["~Middleware"]>
  | HttpApiMiddleware.ClientError<Endpoint["~Middleware"]>
  | HttpClientError.HttpClientError
  | Endpoint["~Error"]["Type"]
  | Schema.SchemaError,
  ControlClient
>;

/** One route of the API, as an operation of its own. */
export const operation = <const G extends Groups, const O extends Exclude<keyof Routes[G], symbol>>(
  group: G,
  name: O,
): Operation<EndpointOf<G, O>> =>
  ((...args: ReadonlyArray<unknown>) =>
    Effect.flatMap(Effect.service(ControlClient), (routes) =>
      (
        routes[group][name] as unknown as (
          ...args: ReadonlyArray<unknown>
        ) => Effect.Effect<unknown>
      )(...args),
    )) as unknown as Operation<EndpointOf<G, O>>;

type PageOf<F> = F extends (
  ...args: ReadonlyArray<never>
) => Effect.Effect<infer A, unknown, unknown>
  ? A extends Page<infer Item>
    ? Item
    : never
  : never;

type InputOf<F> = F extends (input: infer I) => unknown
  ? I
  : F extends (input?: infer I) => unknown
    ? I | undefined
    : never;

/** What is asked of a list's route, as a page of it after the first is asked for. */
type Paged = { readonly query?: { readonly cursor?: string | undefined } } | undefined;

type ErrorOf<F> = F extends (
  ...args: ReadonlyArray<never>
) => Effect.Effect<unknown, infer E, unknown>
  ? E
  : never;

type ContextOf<F> = F extends (
  ...args: ReadonlyArray<never>
) => Effect.Effect<unknown, unknown, infer R>
  ? R
  : never;

/**
 * A list's operation, with its pages and its items as streams: each page is asked for once
 * what is before it has been taken, and none once the stream is done with. `all` takes every
 * page, for a list that is not too long to have whole.
 */
export type Paginated<F extends Call> = F & {
  readonly pages: (input: InputOf<F>) => Stream.Stream<Page<PageOf<F>>, ErrorOf<F>, ContextOf<F>>;
  readonly items: (input: InputOf<F>) => Stream.Stream<PageOf<F>, ErrorOf<F>, ContextOf<F>>;
  readonly all: (
    input: InputOf<F>,
  ) => Effect.Effect<ReadonlyArray<PageOf<F>>, ErrorOf<F>, ContextOf<F>>;
};

/** A list's operation, with `pages`, `items` and `all` beside it. */
export const paginated = <F extends Call>(list: F): Paginated<F> => {
  const call = list as unknown as (input: Paged) => Effect.Effect<Page<unknown>, unknown, unknown>;
  const pages = (input: Paged) =>
    Stream.paginate(input?.query?.cursor, (cursor: string | undefined) =>
      call(cursor === undefined ? input : { ...input, query: { ...input?.query, cursor } }).pipe(
        Effect.map((page) => [[page], Option.fromNullishOr(page.meta.next)] as const),
      ),
    );
  const items = (input: Paged) =>
    Stream.flatMap(pages(input), (page) => Stream.fromIterable(page.data));
  return Object.assign(list, {
    pages,
    items,
    all: (input: Paged) => Stream.runCollect(items(input)),
  }) as unknown as Paginated<F>;
};
