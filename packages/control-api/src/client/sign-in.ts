import * as Effect from "effect/Effect";
import { client, type Request, whole } from "./operation.ts";

/** `GET /sign-in/providers` */
export const providers = whole((request: Request<"signIn", "providers">) =>
  Effect.flatMap(client, (routes) => routes.signIn.providers(request)),
);
