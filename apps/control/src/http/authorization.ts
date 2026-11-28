import { Authorization, CurrentCaller } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Accounts } from "../accounts/service.ts";
import { Unauthorized } from "../errors.ts";
import { actorOf, Doer } from "../events/doer.ts";
import { Settings } from "../settings/service.ts";
import { bearerOf, callerOf } from "./caller.ts";
import { doing } from "./doer.ts";
import { originOf } from "./origin.ts";

export const layer = Layer.effect(
  Authorization,
  Effect.gen(function* () {
    const accounts = yield* Accounts;
    const settings = yield* Settings;
    return Authorization.of({
      // The token is one way to say who comes, and the request is read for the others:
      // a browser that signed in carries cookies and no token.
      bearer: Effect.fn(function* (handled) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (Option.isNone(bearerOf(request)) && !/^(?:GET|HEAD|OPTIONS)$/iu.test(request.method)) {
          const origin = request.headers["origin"];
          const fetchSite = request.headers["sec-fetch-site"];
          if (
            (origin !== undefined && origin !== originOf(settings, request)) ||
            (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none")
          ) {
            return yield* new Unauthorized({
              message: "cookies let in the pages of this program alone: carry a token",
            });
          }
        }
        const caller = yield* callerOf(accounts, request);
        return yield* handled.pipe(
          Effect.provideService(CurrentCaller, caller),
          Effect.provideService(Doer, doing(settings, request, actorOf(caller))),
        );
      }),
    });
  }),
);
