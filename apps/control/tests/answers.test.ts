import { ControlClient, Events, Workspaces } from "@aperture-browser/control-api/client";
import { request } from "@aperture-browser/e2e/src/http.ts";
import { suite } from "@aperture-browser/e2e/src/suite.ts";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import manifest from "../../../packages/control-api/package.json" with { type: "json" };
import * as Control from "./src/control.ts";

suite(Control.layer())("what the API answers, and how a client reads it", (it) => {
  it.effect("a thing is answered in data, a list with meta beside it, a refusal in error", () =>
    Effect.gen(function* () {
      const control = yield* Control.Control;
      const ada = yield* Control.account("Ada");
      const team = yield* ada.api.workspaces.create({ payload: { name: "Team" } });

      const account = yield* request(control.url, ada.token, "GET", "/api/control/account");
      expect(account).toMatchObject({ status: 200, body: { data: { id: ada.account.id } } });

      const workspaces = yield* request(control.url, ada.token, "GET", "/api/control/workspaces");
      expect(workspaces).toMatchObject({
        status: 200,
        body: { data: [{ id: team.id, name: "Team" }], meta: { next: null } },
      });

      const missing = "0198c0de-0000-7000-8000-000000000000";
      expect(
        yield* request(control.url, ada.token, "GET", `/api/control/sessions/${missing}`),
      ).toEqual({
        status: 404,
        body: {
          error: {
            code: "SessionNotFound",
            message: "Session not found",
            details: { id: missing },
          },
        },
      });
      expect(yield* request(control.url, "", "GET", "/api/control/workspaces")).toMatchObject({
        status: 401,
        body: { error: { code: "Unauthorized" } },
      });
    }),
  );

  it.effect("a request a route does not take is told where it is wrong", () =>
    Effect.gen(function* () {
      const control = yield* Control.Control;
      const ada = yield* Control.account("Bea");
      const answer = yield* request(
        control.url,
        ada.token,
        "GET",
        "/api/control/events?limit=many",
      );
      expect(answer).toMatchObject({
        status: 400,
        body: {
          error: {
            code: "RequestInvalid",
            details: { issues: [{ path: ["query", "limit"] }] },
          },
        },
      });
    }),
  );

  it.effect(
    "a list's operation asks for each page after the one before, as far as it is taken",
    () =>
      Effect.gen(function* () {
        const control = yield* Control.Control;
        const cy = yield* Control.account("Cy");
        for (const name of ["One", "Two", "Three"]) {
          yield* cy.api.workspaces.create({ payload: { name } });
        }
        const asked = { query: { kind: "workspace.created" as const, limit: 1 } };
        const client = ControlClient.layer({ baseUrl: control.url, token: cy.token });

        const pages = yield* Stream.runCollect(Events.list.pages(asked)).pipe(
          Effect.provide(client),
        );
        expect(pages.map((page) => page.data.map((event) => event.resource?.label))).toEqual([
          ["Three"],
          ["Two"],
          ["One"],
        ]);
        expect(pages.map((page) => page.meta.next === null)).toEqual([false, false, true]);

        // Two items taken ask for two pages, and no third.
        const firstTwo = yield* Stream.runCollect(Stream.take(Events.list.items(asked), 2)).pipe(
          Effect.provide(client),
        );
        expect(firstTwo.map((event) => event.resource?.label)).toEqual(["Three", "Two"]);

        expect(
          (yield* Workspaces.list.all().pipe(Effect.provide(client))).map((one) => one.name).sort(),
        ).toEqual(["One", "Three", "Two"]);
      }),
  );

  it.effect("the client says what it is and which version, before it what calls it", () =>
    Effect.gen(function* () {
      const control = yield* Control.Control;
      const dee = yield* Control.account("Dee");
      const told: Array<string | undefined> = [];
      const telling = Layer.effect(
        HttpClient.HttpClient,
        Effect.map(Effect.service(HttpClient.HttpClient), (http) =>
          // What is sent, as it leaves: after the client has said all it says of a request.
          HttpClient.make((sent) =>
            Effect.andThen(
              Effect.sync(() => told.push(sent.headers["user-agent"])),
              http.execute(sent),
            ),
          ),
        ),
      );
      const reading = (userAgent?: string) =>
        Events.list({ query: { limit: 1 } }).pipe(
          Effect.provide(
            ControlClient.layer({ baseUrl: control.url, token: dee.token, userAgent }).pipe(
              Layer.provide(telling),
            ),
          ),
        );
      yield* reading();
      yield* reading("checks/1.2.3");
      expect(told).toEqual([
        `aperture-control-api/${manifest.version}`,
        `checks/1.2.3 aperture-control-api/${manifest.version}`,
      ]);
    }),
  );
});
