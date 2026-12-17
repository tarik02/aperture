import { operation } from "./operation.ts";

/** `GET /settings` */
export const instance = operation("settings", "instance");
/** `PUT /settings/:key` */
export const setInstance = operation("settings", "setInstance");
/** `DELETE /settings/:key` */
export const clearInstance = operation("settings", "clearInstance");
/** `GET /workspaces/:id/settings` */
export const workspace = operation("settings", "workspace");
/** `PUT /workspaces/:id/settings/:key` */
export const setWorkspace = operation("settings", "setWorkspace");
/** `DELETE /workspaces/:id/settings/:key` */
export const clearWorkspace = operation("settings", "clearWorkspace");
/** `GET /account/settings` */
export const account = operation("settings", "account");
/** `PUT /account/settings/:key` */
export const setAccount = operation("settings", "setAccount");
/** `DELETE /account/settings/:key` */
export const clearAccount = operation("settings", "clearAccount");
/** `GET /accounts/:accountId/settings` */
export const person = operation("settings", "person");
/** `PUT /accounts/:accountId/settings/:key` */
export const setPerson = operation("settings", "setPerson");
/** `DELETE /accounts/:accountId/settings/:key` */
export const clearPerson = operation("settings", "clearPerson");
/** `GET /workspaces/:id/members/:accountId/settings` */
export const member = operation("settings", "member");
/** `PUT /workspaces/:id/members/:accountId/settings/:key` */
export const setMember = operation("settings", "setMember");
/** `DELETE /workspaces/:id/members/:accountId/settings/:key` */
export const clearMember = operation("settings", "clearMember");
/** `GET /sessions/:id/settings` */
export const session = operation("settings", "session");
/** `PUT /sessions/:id/settings/:key` */
export const setSession = operation("settings", "setSession");
/** `DELETE /sessions/:id/settings/:key` */
export const clearSession = operation("settings", "clearSession");
