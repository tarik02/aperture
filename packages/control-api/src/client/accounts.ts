import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /account` */
export const current = (request: Request<"accounts", "current">) =>
  Effect.flatMap(client, (routes) => routes.accounts.current(request));
/** `GET /account/tokens` */
export const tokens = whole((request: Request<"accounts", "tokens">) =>
  Effect.flatMap(client, (routes) => routes.accounts.tokens(request)),
);
/** `POST /account/tokens` */
export const createOwnToken = (request: Request<"accounts", "createOwnToken">) =>
  Effect.flatMap(client, (routes) => routes.accounts.createOwnToken(request));
/** `DELETE /account/tokens/:id` */
export const revokeToken = (request: Request<"accounts", "revokeToken">) =>
  Effect.flatMap(client, (routes) => routes.accounts.revokeToken(request));
/** `GET /accounts` */
export const list = whole((request: Request<"accounts", "list">) =>
  Effect.flatMap(client, (routes) => routes.accounts.list(request)),
);
/** `GET /accounts/lookup` */
export const lookup = (request: Request<"accounts", "lookup">) =>
  Effect.flatMap(client, (routes) => routes.accounts.lookup(request));
/** `POST /accounts` */
export const create = (request: Request<"accounts", "create">) =>
  Effect.flatMap(client, (routes) => routes.accounts.create(request));
/** `GET /accounts/:id` */
export const get = (request: Request<"accounts", "get">) =>
  Effect.flatMap(client, (routes) => routes.accounts.get(request));
/** `PATCH /accounts/:id` */
export const change = (request: Request<"accounts", "change">) =>
  Effect.flatMap(client, (routes) => routes.accounts.change(request));
/** `POST /accounts/:id/second-factor/reset` */
export const resetSecondFactor = (request: Request<"accounts", "resetSecondFactor">) =>
  Effect.flatMap(client, (routes) => routes.accounts.resetSecondFactor(request));
/** `POST /accounts/:id/disable` */
export const disable = (request: Request<"accounts", "disable">) =>
  Effect.flatMap(client, (routes) => routes.accounts.disable(request));
/** `POST /accounts/:id/enable` */
export const enable = (request: Request<"accounts", "enable">) =>
  Effect.flatMap(client, (routes) => routes.accounts.enable(request));
/** `DELETE /accounts/:id` */
export const remove = (request: Request<"accounts", "remove">) =>
  Effect.flatMap(client, (routes) => routes.accounts.remove(request));
/** `POST /accounts/:id/passkeys/remove` */
export const removePasskeys = (request: Request<"accounts", "removePasskeys">) =>
  Effect.flatMap(client, (routes) => routes.accounts.removePasskeys(request));
/** `POST /accounts/:id/setup-token` */
export const createSetupToken = (request: Request<"accounts", "createSetupToken">) =>
  Effect.flatMap(client, (routes) => routes.accounts.createSetupToken(request));
/** `POST /accounts/:id/tokens` */
export const createToken = (request: Request<"accounts", "createToken">) =>
  Effect.flatMap(client, (routes) => routes.accounts.createToken(request));
/** `GET /accounts/:id/tokens` */
export const tokensOf = whole((request: Request<"accounts", "tokensOf">) =>
  Effect.flatMap(client, (routes) => routes.accounts.tokensOf(request)),
);
/** `DELETE /accounts/:id/tokens/:tokenId` */
export const revokeTokenOf = (request: Request<"accounts", "revokeTokenOf">) =>
  Effect.flatMap(client, (routes) => routes.accounts.revokeTokenOf(request));
