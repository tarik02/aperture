import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { consoleClient, consoleRuntime, type Client } from "#/lib/browser-http.ts";
import { refusedHere, signChanged } from "#/lib/sign.ts";
import { keepToken, token } from "#/lib/token.ts";
import { isFailure } from "#/lib/response.ts";

export { consoleRuntime, type Client };
export { isFailure, told, type Failure } from "#/lib/response.ts";

/** One typed call of the API with a token. */
export const requestAs = <A, E>(
  bearer: string | undefined,
  use: (client: Client) => Effect.Effect<A, E>,
) =>
  consoleClient(bearer).pipe(
    Effect.flatMap(use),
    Effect.tapError((error) =>
      Effect.sync(() => {
        if (!isFailure(error) || error._tag !== "Unauthorized" || bearer !== token()) {
          return;
        }
        if (bearer === undefined) {
          // The cookies sign nobody in any more: signed out in another tab, or run out.
          refusedHere();
        } else {
          // A token that is nobody's any more signs nobody in. The other tabs hear of it
          // from what the browser keeps.
          keepToken(undefined);
          signChanged();
        }
      }),
    ),
  );

/** One call of the API for Promise consumers. */
export const callAs = <A, E>(
  bearer: string | undefined,
  use: (client: Client) => Effect.Effect<A, E>,
) => consoleRuntime.runPromise(requestAs(bearer, use));

/** One call with the token that is signed in with. */
export const call = <A, E>(use: (client: Client) => Effect.Effect<A, E>) => callAs(token(), use);

const COOKIE = "/api/control/route/cookie";

/**
 * Has the browser carry the token to sessions' paths by itself, where a page cannot put
 * it on a request: the session's socket, a picture.
 */
export const carry = (bearer: string) =>
  consoleRuntime.runPromise(
    HttpClient.post(COOKIE, { headers: { Authorization: `Bearer ${bearer}` } }).pipe(Effect.asVoid),
  );

export const forget = () => consoleRuntime.runPromise(HttpClient.del(COOKIE).pipe(Effect.asVoid));
