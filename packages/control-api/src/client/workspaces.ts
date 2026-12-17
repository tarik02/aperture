import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /workspaces` */
export const list = whole((request: Request<"workspaces", "list">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.list(request)),
);
/** `POST /workspaces` */
export const create = (request: Request<"workspaces", "create">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.create(request));
/** `PATCH /workspaces/:id` */
export const rename = (request: Request<"workspaces", "rename">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.rename(request));
/** `DELETE /workspaces/:id` */
export const delete_ = (request: Request<"workspaces", "delete">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.delete(request));
/** `GET /workspaces/:id/members` */
export const members = whole((request: Request<"workspaces", "members">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.members(request)),
);
/** `PUT /workspaces/:id/members/:accountId` */
export const admit = (request: Request<"workspaces", "admit">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.admit(request));
/** `DELETE /workspaces/:id/members/:accountId` */
export const dismiss = (request: Request<"workspaces", "dismiss">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.dismiss(request));
/** `GET /accounts/:accountId/workspaces` */
export const ofAccount = whole((request: Request<"workspaces", "ofAccount">) =>
  Effect.flatMap(client, (routes) => routes.workspaces.ofAccount(request)),
);

export { delete_ as delete };
