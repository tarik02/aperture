import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /oauth/request` */
export const asking = (request: Request<"grants", "asking">) =>
  Effect.flatMap(client, (routes) => routes.grants.asking(request));
/** `GET /oauth/grants` */
export const list = whole((request: Request<"grants", "list">) =>
  Effect.flatMap(client, (routes) => routes.grants.list(request)),
);
/** `POST /oauth/grants` */
export const approve = (request: Request<"grants", "approve">) =>
  Effect.flatMap(client, (routes) => routes.grants.approve(request));
/** `DELETE /oauth/grants/:id` */
export const revoke = (request: Request<"grants", "revoke">) =>
  Effect.flatMap(client, (routes) => routes.grants.revoke(request));
