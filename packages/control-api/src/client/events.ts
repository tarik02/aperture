import { operation, paginated } from "./operation.ts";

/** `GET /events` */
export const list = paginated(operation("events", "list"));
