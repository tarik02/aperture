/**
 * The control plane's API as operations, one for each route, grouped as its routes are:
 * `Sessions.create`, `Snapshots.list`, … Each is an `Effect` that asks for a `ControlClient`,
 * which `ControlClient.layer({ baseUrl, token })` makes of the `HttpClient` there is. A list's
 * operation has `pages` and `items` beside it, streams that ask for each page in turn, and
 * `all`. Requests carry `User-Agent: aperture-control-api/<version>`.
 */
export {
  ControlClient,
  type ControlClientOptions,
  type Paginated,
  type Request,
  USER_AGENT,
} from "./client/operation.ts";
export * as About from "./client/about.ts";
export * as AtHands from "./client/at-hand.ts";
export * as Accounts from "./client/accounts.ts";
export * as Events from "./client/events.ts";
export * as FirstAdmin from "./client/first-admin.ts";
export * as Grants from "./client/grants.ts";
export * as Health from "./client/health.ts";
export * as Nodes from "./client/nodes.ts";
export * as Providers from "./client/providers.ts";
export * as Search from "./client/search.ts";
export * as Sessions from "./client/sessions.ts";
export * as Settings from "./client/settings.ts";
export * as Shares from "./client/shares.ts";
export * as SignIn from "./client/sign-in.ts";
export * as Snapshots from "./client/snapshots.ts";
export * as Workspaces from "./client/workspaces.ts";
