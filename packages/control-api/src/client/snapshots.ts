import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /snapshots` */
export const list = whole((request: Request<"snapshots", "list">) =>
  Effect.flatMap(client, (routes) => routes.snapshots.list(request)),
);
/** `POST /sessions/:id/snapshots` */
export const take = (request: Request<"snapshots", "take">) =>
  Effect.flatMap(client, (routes) => routes.snapshots.take(request));
/** `GET /snapshots/:id` */
export const get = (request: Request<"snapshots", "get">) =>
  Effect.flatMap(client, (routes) => routes.snapshots.get(request));
/** `PATCH /snapshots/:id` */
export const describe = (request: Request<"snapshots", "describe">) =>
  Effect.flatMap(client, (routes) => routes.snapshots.describe(request));
/** `DELETE /snapshots/:id` */
export const delete_ = (request: Request<"snapshots", "delete">) =>
  Effect.flatMap(client, (routes) => routes.snapshots.delete(request));

export { delete_ as delete };
