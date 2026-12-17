import { operation, paginated } from "./operation.ts";

/** `GET /nodes` */
export const list = paginated(operation("nodes", "list"));
/** `POST /nodes/:id/release` */
export const release = operation("nodes", "release");
/** `GET /registration-tokens` */
export const registrationTokens = paginated(operation("nodes", "registrationTokens"));
/** `POST /registration-tokens` */
export const createRegistrationToken = operation("nodes", "createRegistrationToken");
/** `DELETE /registration-tokens/:id` */
export const revokeRegistrationToken = operation("nodes", "revokeRegistrationToken");
