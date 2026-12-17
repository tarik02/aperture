import * as Effect from "effect/Effect";
import { client, type Request } from "./operation.ts";

/** `GET /sign-in-providers` */
export const list = (request: Request<"providers", "list">) =>
  Effect.flatMap(client, (routes) => routes.providers.list(request));
/** `POST /sign-in-providers` */
export const create = (request: Request<"providers", "create">) =>
  Effect.flatMap(client, (routes) => routes.providers.create(request));
/** `POST /sign-in-providers/check` */
export const check = (request: Request<"providers", "check">) =>
  Effect.flatMap(client, (routes) => routes.providers.check(request));
/** `PATCH /sign-in-providers/:id` */
export const change = (request: Request<"providers", "change">) =>
  Effect.flatMap(client, (routes) => routes.providers.change(request));
/** `DELETE /sign-in-providers/:id` */
export const remove = (request: Request<"providers", "remove">) =>
  Effect.flatMap(client, (routes) => routes.providers.remove(request));
