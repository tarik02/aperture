import { operation, paginated } from "./operation.ts";

/** `GET /sign-in/providers` */
export const providers = paginated(operation("signIn", "providers"));
