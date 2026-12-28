import * as Effect from "effect/Effect";
import { client, type Request } from "./operation.ts";

/** `GET /account/at-hand` */
export const list = Effect.flatMap(client, (routes) => routes.atHand.list({}));
/** `PUT /account/at-hand` */
export const keep = (request: Request<"atHand", "keep">) =>
  Effect.flatMap(client, (routes) => routes.atHand.keep(request));
