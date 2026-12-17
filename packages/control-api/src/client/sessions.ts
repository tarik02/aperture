import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /sessions` */
export const list = whole((request: Request<"sessions", "list">) =>
  Effect.flatMap(client, (routes) => routes.sessions.list(request)),
);
/** `POST /sessions` */
export const create = (request: Request<"sessions", "create">) =>
  Effect.flatMap(client, (routes) => routes.sessions.create(request));
/** `GET /sessions/:id` */
export const get = (request: Request<"sessions", "get">) =>
  Effect.flatMap(client, (routes) => routes.sessions.get(request));
/** `PATCH /sessions/:id` */
export const describe = (request: Request<"sessions", "describe">) =>
  Effect.flatMap(client, (routes) => routes.sessions.describe(request));
/** `GET /sessions/:id/proxy` */
export const proxy = (request: Request<"sessions", "proxy">) =>
  Effect.flatMap(client, (routes) => routes.sessions.proxy(request));
/** `PUT /sessions/:id/proxy` */
export const setProxy = (request: Request<"sessions", "setProxy">) =>
  Effect.flatMap(client, (routes) => routes.sessions.setProxy(request));
/** `POST /sessions/:id/suspend` */
export const suspend = (request: Request<"sessions", "suspend">) =>
  Effect.flatMap(client, (routes) => routes.sessions.suspend(request));
/** `POST /sessions/:id/resume` */
export const resume = (request: Request<"sessions", "resume">) =>
  Effect.flatMap(client, (routes) => routes.sessions.resume(request));
/** `PUT /sessions/:id/pin` */
export const pin = (request: Request<"sessions", "pin">) =>
  Effect.flatMap(client, (routes) => routes.sessions.pin(request));
/** `PUT /sessions/:id/star` */
export const star = (request: Request<"sessions", "star">) =>
  Effect.flatMap(client, (routes) => routes.sessions.star(request));
/** `DELETE /sessions/:id` */
export const delete_ = (request: Request<"sessions", "delete">) =>
  Effect.flatMap(client, (routes) => routes.sessions.delete(request));
/** `POST /sessions/:id/tickets` */
export const createTicket = (request: Request<"sessions", "createTicket">) =>
  Effect.flatMap(client, (routes) => routes.sessions.createTicket(request));
/** `POST /sessions/:id/file-links` */
export const createFileLink = (request: Request<"sessions", "createFileLink">) =>
  Effect.flatMap(client, (routes) => routes.sessions.createFileLink(request));

export { delete_ as delete };
