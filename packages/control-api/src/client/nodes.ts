import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /nodes` */
export const list = whole((request: Request<"nodes", "list">) =>
  Effect.flatMap(client, (routes) => routes.nodes.list(request)),
);
/** `POST /nodes/:id/release` */
export const release = (request: Request<"nodes", "release">) =>
  Effect.flatMap(client, (routes) => routes.nodes.release(request));
/** `GET /registration-tokens` */
export const registrationTokens = whole((request: Request<"nodes", "registrationTokens">) =>
  Effect.flatMap(client, (routes) => routes.nodes.registrationTokens(request)),
);
/** `POST /registration-tokens` */
export const createRegistrationToken = (request: Request<"nodes", "createRegistrationToken">) =>
  Effect.flatMap(client, (routes) => routes.nodes.createRegistrationToken(request));
/** `DELETE /registration-tokens/:id` */
export const revokeRegistrationToken = (request: Request<"nodes", "revokeRegistrationToken">) =>
  Effect.flatMap(client, (routes) => routes.nodes.revokeRegistrationToken(request));
