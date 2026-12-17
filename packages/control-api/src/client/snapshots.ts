import { operation, paginated } from "./operation.ts";

/** `GET /snapshots` */
export const list = paginated(operation("snapshots", "list"));
/** `POST /sessions/:id/snapshots` */
export const take = operation("snapshots", "take");
/** `GET /snapshots/:id` */
export const get = operation("snapshots", "get");
/** `PATCH /snapshots/:id` */
export const describe = operation("snapshots", "describe");
/** `DELETE /snapshots/:id` */
export const delete_ = operation("snapshots", "delete");

export { delete_ as delete };
