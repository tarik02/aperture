import * as Effect from "effect/Effect";
import { client, type Request } from "./operation.ts";

/** `GET /first-admin` */
export const awaited = (request: Request<"firstAdmin", "awaited">) =>
  Effect.flatMap(client, (routes) => routes.firstAdmin.awaited(request));
/** `POST /first-admin` */
export const create = (request: Request<"firstAdmin", "create">) =>
  Effect.flatMap(client, (routes) => routes.firstAdmin.create(request));
