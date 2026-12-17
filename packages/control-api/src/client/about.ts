import * as Effect from "effect/Effect";
import { client, type Request } from "./operation.ts";

/** `GET /about` */
export const get = (request: Request<"about", "get">) =>
  Effect.flatMap(client, (routes) => routes.about.get(request));
