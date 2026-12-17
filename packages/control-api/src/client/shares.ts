import { operation, paginated } from "./operation.ts";

/** `GET /sessions/:id/shares` */
export const list = paginated(operation("shares", "list"));
/** `POST /sessions/:id/shares` */
export const create = operation("shares", "create");
/** `DELETE /sessions/:id/shares/:shareId` */
export const revoke = operation("shares", "revoke");
