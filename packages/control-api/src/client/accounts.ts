import { operation, paginated } from "./operation.ts";

/** `GET /account` */
export const current = operation("accounts", "current");
/** `GET /account/tokens` */
export const tokens = paginated(operation("accounts", "tokens"));
/** `POST /account/tokens` */
export const createOwnToken = operation("accounts", "createOwnToken");
/** `DELETE /account/tokens/:id` */
export const revokeToken = operation("accounts", "revokeToken");
/** `GET /accounts` */
export const list = paginated(operation("accounts", "list"));
/** `GET /accounts/lookup` */
export const lookup = operation("accounts", "lookup");
/** `POST /accounts` */
export const create = operation("accounts", "create");
/** `GET /accounts/:id` */
export const get = operation("accounts", "get");
/** `PATCH /accounts/:id` */
export const change = operation("accounts", "change");
/** `POST /accounts/:id/second-factor/reset` */
export const resetSecondFactor = operation("accounts", "resetSecondFactor");
/** `POST /accounts/:id/disable` */
export const disable = operation("accounts", "disable");
/** `POST /accounts/:id/enable` */
export const enable = operation("accounts", "enable");
/** `DELETE /accounts/:id` */
export const remove = operation("accounts", "remove");
/** `POST /accounts/:id/passkeys/remove` */
export const removePasskeys = operation("accounts", "removePasskeys");
/** `POST /accounts/:id/setup-token` */
export const createSetupToken = operation("accounts", "createSetupToken");
/** `POST /accounts/:id/tokens` */
export const createToken = operation("accounts", "createToken");
/** `GET /accounts/:id/tokens` */
export const tokensOf = paginated(operation("accounts", "tokensOf"));
/** `DELETE /accounts/:id/tokens/:tokenId` */
export const revokeTokenOf = operation("accounts", "revokeTokenOf");
