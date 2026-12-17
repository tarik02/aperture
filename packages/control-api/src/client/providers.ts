import { operation } from "./operation.ts";

/** `GET /sign-in-providers` */
export const list = operation("providers", "list");
/** `POST /sign-in-providers` */
export const create = operation("providers", "create");
/** `POST /sign-in-providers/check` */
export const check = operation("providers", "check");
/** `PATCH /sign-in-providers/:id` */
export const change = operation("providers", "change");
/** `DELETE /sign-in-providers/:id` */
export const remove = operation("providers", "remove");
