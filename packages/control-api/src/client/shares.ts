import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /sessions/:id/shares` */
export const list = whole((request: Request<"shares", "list">) =>
  Effect.flatMap(client, (routes) => routes.shares.list(request)),
);
/** `POST /sessions/:id/shares` */
export const create = (request: Request<"shares", "create">) =>
  Effect.flatMap(client, (routes) => routes.shares.create(request));
/** `DELETE /sessions/:id/shares/:shareId` */
export const revoke = (request: Request<"shares", "revoke">) =>
  Effect.flatMap(client, (routes) => routes.shares.revoke(request));
