import { operation, paginated } from "./operation.ts";

/** `GET /sessions` */
export const list = paginated(operation("sessions", "list"));
/** `POST /sessions` */
export const create = operation("sessions", "create");
/** `GET /sessions/:id` */
export const get = operation("sessions", "get");
/** `PATCH /sessions/:id` */
export const describe = operation("sessions", "describe");
/** `GET /sessions/:id/proxy` */
export const proxy = operation("sessions", "proxy");
/** `PUT /sessions/:id/proxy` */
export const setProxy = operation("sessions", "setProxy");
/** `POST /sessions/:id/suspend` */
export const suspend = operation("sessions", "suspend");
/** `POST /sessions/:id/resume` */
export const resume = operation("sessions", "resume");
/** `PUT /sessions/:id/pin` */
export const pin = operation("sessions", "pin");
/** `PUT /sessions/:id/star` */
export const star = operation("sessions", "star");
/** `DELETE /sessions/:id` */
export const delete_ = operation("sessions", "delete");
/** `POST /sessions/:id/tickets` */
export const createTicket = operation("sessions", "createTicket");
/** `POST /sessions/:id/file-links` */
export const createFileLink = operation("sessions", "createFileLink");

export { delete_ as delete };
