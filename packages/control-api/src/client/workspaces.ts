import { operation, paginated } from "./operation.ts";

/** `GET /workspaces` */
export const list = paginated(operation("workspaces", "list"));
/** `POST /workspaces` */
export const create = operation("workspaces", "create");
/** `PATCH /workspaces/:id` */
export const rename = operation("workspaces", "rename");
/** `DELETE /workspaces/:id` */
export const delete_ = operation("workspaces", "delete");
/** `GET /workspaces/:id/members` */
export const members = paginated(operation("workspaces", "members"));
/** `PUT /workspaces/:id/members/:accountId` */
export const admit = operation("workspaces", "admit");
/** `DELETE /workspaces/:id/members/:accountId` */
export const dismiss = operation("workspaces", "dismiss");
/** `GET /accounts/:accountId/workspaces` */
export const ofAccount = paginated(operation("workspaces", "ofAccount"));

export { delete_ as delete };
