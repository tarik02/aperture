import * as Effect from "effect/Effect";
import { client, type Request } from "./operation.ts";

/** `GET /settings` */
export const instance = (request: Request<"settings", "instance">) =>
  Effect.flatMap(client, (routes) => routes.settings.instance(request));
/** `PUT /settings/:key` */
export const setInstance = (request: Request<"settings", "setInstance">) =>
  Effect.flatMap(client, (routes) => routes.settings.setInstance(request));
/** `DELETE /settings/:key` */
export const clearInstance = (request: Request<"settings", "clearInstance">) =>
  Effect.flatMap(client, (routes) => routes.settings.clearInstance(request));
/** `GET /workspaces/:id/settings` */
export const workspace = (request: Request<"settings", "workspace">) =>
  Effect.flatMap(client, (routes) => routes.settings.workspace(request));
/** `PUT /workspaces/:id/settings/:key` */
export const setWorkspace = (request: Request<"settings", "setWorkspace">) =>
  Effect.flatMap(client, (routes) => routes.settings.setWorkspace(request));
/** `DELETE /workspaces/:id/settings/:key` */
export const clearWorkspace = (request: Request<"settings", "clearWorkspace">) =>
  Effect.flatMap(client, (routes) => routes.settings.clearWorkspace(request));
/** `GET /account/settings` */
export const account = (request: Request<"settings", "account">) =>
  Effect.flatMap(client, (routes) => routes.settings.account(request));
/** `PUT /account/settings/:key` */
export const setAccount = (request: Request<"settings", "setAccount">) =>
  Effect.flatMap(client, (routes) => routes.settings.setAccount(request));
/** `DELETE /account/settings/:key` */
export const clearAccount = (request: Request<"settings", "clearAccount">) =>
  Effect.flatMap(client, (routes) => routes.settings.clearAccount(request));
/** `GET /accounts/:accountId/settings` */
export const person = (request: Request<"settings", "person">) =>
  Effect.flatMap(client, (routes) => routes.settings.person(request));
/** `PUT /accounts/:accountId/settings/:key` */
export const setPerson = (request: Request<"settings", "setPerson">) =>
  Effect.flatMap(client, (routes) => routes.settings.setPerson(request));
/** `DELETE /accounts/:accountId/settings/:key` */
export const clearPerson = (request: Request<"settings", "clearPerson">) =>
  Effect.flatMap(client, (routes) => routes.settings.clearPerson(request));
/** `GET /workspaces/:id/members/:accountId/settings` */
export const member = (request: Request<"settings", "member">) =>
  Effect.flatMap(client, (routes) => routes.settings.member(request));
/** `PUT /workspaces/:id/members/:accountId/settings/:key` */
export const setMember = (request: Request<"settings", "setMember">) =>
  Effect.flatMap(client, (routes) => routes.settings.setMember(request));
/** `DELETE /workspaces/:id/members/:accountId/settings/:key` */
export const clearMember = (request: Request<"settings", "clearMember">) =>
  Effect.flatMap(client, (routes) => routes.settings.clearMember(request));
/** `GET /sessions/:id/settings` */
export const session = (request: Request<"settings", "session">) =>
  Effect.flatMap(client, (routes) => routes.settings.session(request));
/** `PUT /sessions/:id/settings/:key` */
export const setSession = (request: Request<"settings", "setSession">) =>
  Effect.flatMap(client, (routes) => routes.settings.setSession(request));
/** `DELETE /sessions/:id/settings/:key` */
export const clearSession = (request: Request<"settings", "clearSession">) =>
  Effect.flatMap(client, (routes) => routes.settings.clearSession(request));
