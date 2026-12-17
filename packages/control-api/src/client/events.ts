import * as Effect from "effect/Effect";
import { client, paginated, type Request } from "./operation.ts";

/** `GET /events` */
export const list = paginated(
  (request: Request<"events", "list">) =>
    Effect.flatMap(client, (routes) => routes.events.list(request)),
  (request, cursor) => ({ ...request, query: { ...request.query, cursor } }),
);
