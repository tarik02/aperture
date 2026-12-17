import { operation } from "./operation.ts";

/** `GET /health` */
export const check = operation("health", "check");
