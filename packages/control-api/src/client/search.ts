import * as Effect from "effect/Effect";
import { client, type Request } from "./operation.ts";

/** `GET /search` */
export const find = (request: Request<"search", "find">) =>
  Effect.flatMap(client, (routes) => routes.search.find(request));
