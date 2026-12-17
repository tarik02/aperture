import * as Effect from "effect/Effect";
import { client, type Request } from "./operation.ts";

/** `GET /health` */
export const check = (request: Request<"health", "check">) =>
  Effect.flatMap(client, (routes) => routes.health.check(request));
