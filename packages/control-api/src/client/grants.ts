import { operation, paginated } from "./operation.ts";

/** `GET /oauth/request` */
export const asking = operation("grants", "asking");
/** `GET /oauth/grants` */
export const list = paginated(operation("grants", "list"));
/** `POST /oauth/grants` */
export const approve = operation("grants", "approve");
/** `DELETE /oauth/grants/:id` */
export const revoke = operation("grants", "revoke");
