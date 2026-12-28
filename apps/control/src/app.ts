import { Api, PREFIX } from "@aperture-browser/control-api";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Effect from "effect/Effect";
import * as HttpHeaders from "effect/http/Headers";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpStaticServer from "effect/http/HttpStaticServer";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as FirstAdmin from "./accounts/first-admin.ts";
import * as Accounts from "./accounts/layer.ts";
import * as AccountsStoreSql from "./accounts/store-sql.ts";
import * as AtHands from "./at-hand/layer.ts";
import * as AtHandStoreSql from "./at-hand/store-sql.ts";
import * as Cluster from "./cluster.ts";
import * as Database from "./database.ts";
import * as EventsForgetting from "./events/forgetting.ts";
import * as Events from "./events/layer.ts";
import * as EventsStoreSql from "./events/store-sql.ts";
import * as Following from "./following.ts";
import * as Forgetting from "./grants/forgetting.ts";
import * as Grants from "./grants/layer.ts";
import * as GrantsStoreSql from "./grants/store-sql.ts";
import * as Authorization from "./http/authorization.ts";
import * as Handlers from "./http/handlers.ts";
import * as Headers from "./http/headers.ts";
import * as RequestErrors from "./http/request-errors.ts";
import * as IdentityRoutes from "./http/identity.ts";
import * as McpRoutes from "./http/mcp.ts";
import * as OAuthRoutes from "./http/oauth.ts";
import * as NodeServiceRoutes from "./http/nodeService.ts";
import * as Identity from "./identity/layer.ts";
import * as Metrics from "./metrics.ts";
import * as SessionTools from "./mcp/layer.ts";
import * as RoutingRoutes from "./http/routing.ts";
import * as ShareRoutes from "./http/shares.ts";
import * as Nodes from "./nodes/layer.ts";
import * as Lifecycle from "./policy/lifecycle.ts";
import * as Policy from "./policy/layer.ts";
import * as PolicyStoreSql from "./policy/store-sql.ts";
import * as NodesStoreSql from "./nodes/store-sql.ts";
import * as Providers from "./providers/layer.ts";
import * as ProvidersStoreSql from "./providers/store-sql.ts";
import * as RestartsStoreSql from "./restarts/store-sql.ts";
import * as Routing from "./routing/layer.ts";
import * as Sessions from "./sessions/layer.ts";
import * as Secrets from "./secrets.ts";
import { Settings } from "./settings/service.ts";
import * as Shares from "./shares/layer.ts";
import * as SharesStoreSql from "./shares/store-sql.ts";
import * as SessionsStoreSql from "./sessions/store-sql.ts";
import * as Search from "./search/layer.ts";
import * as SearchStoreSql from "./search/store-sql.ts";
import * as Snapshots from "./snapshots/layer.ts";
import * as SnapshotsStoreSql from "./snapshots/store-sql.ts";
import * as Subscriptions from "./subscriptions/layer.ts";
import * as SubscriptionsStoreSql from "./subscriptions/store-sql.ts";
import * as Tickets from "./tickets/layer.ts";
import * as V1Credentials from "./v1-credentials/layer.ts";
import * as Vault from "./vault/layer.ts";
import * as Workspaces from "./workspaces/layer.ts";
import * as WorkspacesStoreSql from "./workspaces/store-sql.ts";

/** The stores on the database the settings name, migrated before anything is asked of it. */
export const stores = Layer.mergeAll(
  AccountsStoreSql.layer,
  AtHandStoreSql.layer,
  EventsStoreSql.layer,
  GrantsStoreSql.layer,
  NodesStoreSql.layer,
  PolicyStoreSql.layer,
  ProvidersStoreSql.layer,
  RestartsStoreSql.layer,
  SearchStoreSql.layer,
  SessionsStoreSql.layer,
  SharesStoreSql.layer,
  SnapshotsStoreSql.layer,
  SubscriptionsStoreSql.layer,
  WorkspacesStoreSql.layer,
  V1Credentials.layer.pipe(Layer.provide(AccountsStoreSql.layer)),
).pipe(Layer.provide(Database.layer));

/** What the control plane knows and does, whoever asks: over HTTP, or by itself. */
export const services = Layer.mergeAll(
  AtHands.layer,
  Search.layer,
  Snapshots.layer,
  Routing.layer,
  Workspaces.layer,
  Subscriptions.layer.pipe(
    Layer.provideMerge(SessionTools.layer),
    Layer.merge(Shares.layer),
    Layer.provide(NodeHttpClient.layerUndici),
  ),
).pipe(
  Layer.provideMerge(Sessions.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      Accounts.layer.pipe(Layer.provide(NodeHttpClient.layerUndici)),
      Grants.layer,
      Tickets.layer,
    ),
  ),
  Layer.provideMerge(Nodes.layer),
  // Below what makes tickets: a ticket gives what the session's settings leave.
  Layer.provideMerge(Policy.layer),
);

const api = HttpApiBuilder.layer(Api, { openapiPath: `${PREFIX}/openapi.json` }).pipe(
  Layer.provide(Handlers.layer),
  Layer.provide(Authorization.layer),
  Layer.provide(RequestErrors.layer),
);

/**
 * The console, where the settings name one: every path that is nothing else's is its page.
 * Its files are dated 1970 in the Nix store, so their validators, made of size and date, do not
 * tell one build's page from another of the same length: even with `no-store`, `HttpStaticServer`
 * still emits `ETag` and `Last-Modified` and answers conditional requests with `304 Not Modified`,
 * keeping a previously cached page or worker alive. What has no hash in its name is therefore
 * served without validators and never answered `304`; what has one is kept for good.
 */
const unhashedConsole = (root: string) =>
  HttpRouter.use(
    Effect.fn(function* (router) {
      const files = yield* HttpStaticServer.make({ root, spa: true, cacheControl: "no-store" });
      yield* router.add("GET", "/*", (request) => {
        const fresh = request.modify({
          headers: HttpHeaders.removeMany(request.headers, ["if-none-match", "if-modified-since"]),
        });
        return files.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, fresh),
          Effect.catch(HttpServerRespondable.toResponse),
          Effect.map((response) =>
            response.pipe(
              HttpServerResponse.removeHeader("etag"),
              HttpServerResponse.removeHeader("last-modified"),
            ),
          ),
        );
      });
    }),
  );

const consolePages = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return Option.match(settings.consoleDir, {
      onNone: () => Layer.empty,
      onSome: (root) =>
        Layer.mergeAll(
          unhashedConsole(root),
          HttpStaticServer.layer({
            root: `${root}/assets`,
            prefix: "/assets",
            cacheControl: "public, max-age=31536000, immutable",
          }),
        ),
    });
  }),
);

/** The metrics, where the settings name an address for them. */
const metrics = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return Option.match(settings.metricsListen, {
      onNone: () => Layer.empty,
      onSome: Metrics.serve,
    });
  }),
);

/**
 * What is done with nobody asking, each job by one of the control planes on the database at
 * a time. What deals the jobs out is theirs alone, so that as this program stops they go to
 * the others at once, and do not wait for the requests that are still answered.
 */
const jobs = Layer.mergeAll(
  Following.layer,
  Forgetting.layer,
  EventsForgetting.layer,
  Lifecycle.layer,
).pipe(Layer.provide(Cluster.layer));

const serving = Layer.mergeAll(
  HttpRouter.serve(
    Layer.mergeAll(
      api,
      NodeServiceRoutes.layer,
      RoutingRoutes.layer,
      ShareRoutes.layer,
      IdentityRoutes.layer,
      McpRoutes.layer,
      OAuthRoutes.layer,
      consolePages,
      Headers.layer,
      Metrics.httpLayer,
    ),
  ),
  metrics,
  jobs,
  FirstAdmin.layer,
  V1Credentials.announce,
).pipe(Layer.provide(services));

/**
 * The control plane on whatever HTTP server it is given: its API, the service nodes call,
 * the following of nodes and the forgetting of what apps left and of old events, for as
 * long as the layer lasts.
 */
/** The providers, which are asked how they are reached by this program itself. */
const providers = Providers.layer.pipe(Layer.provide(NodeHttpClient.layerUndici));

export const layer = serving.pipe(
  Layer.provide(
    Identity.layer.pipe(
      Layer.provideMerge(providers),
      Layer.provideMerge(Events.layer),
      Layer.provideMerge(stores),
    ),
  ),
  Layer.provide(Vault.layer),
  Layer.provide(Secrets.layer),
);
