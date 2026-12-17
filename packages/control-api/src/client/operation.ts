import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Simplify } from "effect/Types";
import manifest from "../../package.json" with { type: "json" };
import { Api } from "../api.ts";
import type { Page } from "../envelope.ts";

const makeClient = (httpClient: HttpClient.HttpClient) =>
  HttpApiClient.makeWith(Api, { httpClient });

/** Every route of the API, as `HttpApiClient` makes it of one `HttpClient`. */
type Routes = Effect.Success<ReturnType<typeof makeClient>>;

/** What the client says it is, in `User-Agent`. */
export const USER_AGENT = `aperture-control-api/${manifest.version}`;

export interface ControlClientOptions {
  /** Where the control plane is reached, as `https://aperture.example.com`; left out, here. */
  readonly baseUrl?: string | undefined;
  /** An account's API token, or an access token an app was given over OAuth. Left out, none. */
  readonly token?: string | undefined;
  /**
   * What calls, as `name/version`: it goes before the client's own in `User-Agent`. A
   * browser's page cannot set that header, and the browser sends its own in its place.
   */
  readonly userAgent?: string | undefined;
}

/**
 * The control plane as the operations reach it: what sends their requests, made once. Each
 * operation asks for it, so where they go and whose token they carry is said in one place.
 */
export class ControlClient extends Context.Service<ControlClient, Routes>()(
  "@aperture-browser/control-api/ControlClient",
) {
  /** The client of the `HttpClient` there is, sending to `baseUrl` with `token`. */
  static readonly layer = (options: ControlClientOptions = {}) => {
    const userAgent =
      options.userAgent === undefined ? USER_AGENT : `${options.userAgent} ${USER_AGENT}`;
    return Layer.effect(
      ControlClient,
      Effect.flatMap(Effect.service(HttpClient.HttpClient), (http) =>
        makeClient(
          http.pipe(
            HttpClient.mapRequest((request) => {
              const based =
                options.baseUrl === undefined
                  ? request
                  : HttpClientRequest.prependUrl(request, options.baseUrl);
              const told = HttpClientRequest.setHeader(based, "user-agent", userAgent);
              return options.token === undefined
                ? told
                : HttpClientRequest.bearerToken(told, options.token);
            }),
          ),
        ),
      ),
    );
  };
}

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

/** What a route of a group is asked with, for its answer decoded. */
export type Request<G extends string, O extends PropertyKey> = Simplify<
  HttpApiEndpoint.ClientRequest<
    EndpointOf<G, O>["~Params"],
    EndpointOf<G, O>["~Query"],
    EndpointOf<G, O>["~Payload"],
    EndpointOf<G, O>["~Headers"],
    "decoded-only",
    never
  >
>;

/** The client the operations call through. */
export const client = Effect.service(ControlClient);

/** A list's operation, with its pages and its items as streams, and `all` of them at once. */
export interface Paginated<I, A, E, R> {
  (request: I): Effect.Effect<Page<A>, E, R>;
  /** Each page, asked for once what is before it has been taken. */
  readonly pages: (request: I) => Stream.Stream<Page<A>, E, R>;
  /** Each item, page after page. */
  readonly items: (request: I) => Stream.Stream<A, E, R>;
  /** Every item, for a list that is not too long to have whole. */
  readonly all: (request: I) => Effect.Effect<ReadonlyArray<A>, E, R>;
}

const withPages = <I, A, E, R>(
  list: (request: I) => Effect.Effect<Page<A>, E, R>,
  pages: (request: I) => Stream.Stream<Page<A>, E, R>,
): Paginated<I, A, E, R> => {
  const items = (request: I) =>
    Stream.flatMap(pages(request), (page) => Stream.fromIterable(page.data));
  return Object.assign(list, {
    pages,
    items,
    all: (request: I) => Stream.runCollect(items(request)),
  });
};

/** A list that is asked page by page: `after` asks for the page after `cursor`. */
export const paginated = <I, A, E, R>(
  list: (request: I) => Effect.Effect<Page<A>, E, R>,
  after: (request: I, cursor: string) => I,
) =>
  withPages(list, (request) =>
    Stream.paginate(request, (asked: I) =>
      Effect.map(
        list(asked),
        (page) =>
          [
            [page],
            Option.map(Option.fromNullishOr(page.meta.next), (next) => after(request, next)),
          ] as const,
      ),
    ),
  );

/** A list that is told whole, as one page. */
export const whole = <I, A, E, R>(list: (request: I) => Effect.Effect<Page<A>, E, R>) =>
  withPages(list, (request) => Stream.fromEffect(list(request)));
