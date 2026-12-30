import { expect } from "@effect/vitest";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { request } from "../src/http.ts";
import * as Mcp from "../src/mcp.ts";
import { Runner } from "../src/runner.ts";
import * as Site from "../src/site.ts";
import { suite } from "../src/suite.ts";
import * as Tickets from "../src/tickets.ts";
import * as Viewer from "../src/viewer.ts";
import { inTab } from "../src/workbench.ts";

const frame = `document.querySelector("iframe[data-devtools-target]")`;
const inspector = `${frame}?.contentDocument`;
const selected = await Effect.runPromise(
  Config.String("APERTURE_ENGINE").pipe(Config.withDefault("")),
);
const capture = Schema.fromJsonString(
  Schema.Struct({ entryCount: Schema.Number, responseCount: Schema.Number }),
);
const engines = {
  webkit: `${inspector}?.body?.innerText`,
  firefox: `${inspector}?.querySelector("#toolbox-panel-iframe-inspector")?.contentWindow.frames[0]?.document.body?.innerText`,
};

for (const [engine, markup] of Object.entries(engines)) {
  if (Object.hasOwn(engines, selected) && engine !== selected) {
    continue;
  }
  const session = Layer.mergeAll(
    Tickets.layer({
      features: ["mcp", "devtools"],
      args: ["--engine", engine, "--egress-allow", "127.0.0.1", "--egress-allow", "::1"],
    }),
    Viewer.layer,
  );
  suite(session)(`${engine} DevTools`, (it) => {
    it.effect("requires write access without exposing raw CDP", () =>
      Effect.gen(function* () {
        const runner = yield* Runner;
        const tickets = yield* Tickets.Tickets;
        const frontend = "/devtools/frontend/devtools_app.html";
        const reader = yield* tickets.ticket({ cdp: "r" });
        const writer = yield* tickets.ticket({ cdp: "rw" });
        expect((yield* request(runner.url, reader, "GET", frontend)).status).toBe(403);
        expect((yield* request(runner.url, writer, "GET", frontend)).status).toBe(200);
        expect((yield* runner.request("GET", "/cdp/json/version")).status).toBe(404);
      }),
    );

    it.effect("follows MCP to another site in the same tab", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const site = yield* Site.serve(
            Site.by(({ url }) =>
              Site.html(
                url === "/before"
                  ? "<main><h1>Before</h1></main>"
                  : "<article><h1>After</h1></article>",
              ),
            ),
          );
          const runner = yield* Runner;
          const mcp = yield* Mcp.connect(runner.url, runner.token);
          const [{ tab }] = yield* runner.targets;
          yield* mcp.call("navigate", { tab, url: `${site.url}/before` });
          const viewer = yield* Viewer.Viewer;
          const page = yield* viewer.open(runner.page());
          yield* Viewer.ready(page);
          yield* page.key("F12", "F12", 123);
          yield* page.until(`${markup}?.includes("<main>")`, "30 seconds");
          yield* page.evaluate(`window.firstInspector = ${inspector}; true`);
          expect(yield* mcp.call("snapshot", { tab })).toContain("Before");
          if (engine === "webkit") {
            yield* mcp.call("network", { action: "start", tab });
          }
          yield* mcp.call("navigate", { tab, url: `http://localhost:${site.port}/after` });
          yield* page.until(`${markup}?.includes("<article>")`, "30 seconds");
          if (engine === "webkit") {
            const status = yield* mcp
              .call("network", { action: "status", tab })
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(capture)));
            expect(status.entryCount).toBeGreaterThan(0);
            expect(status.responseCount).toBeGreaterThan(0);
          }
          expect(yield* page.evaluate(`window.firstInspector === ${inspector}`)).toBe(true);
          expect(yield* inTab(mcp, tab, "document.querySelector('h1').textContent")).toBe("After");
          yield* page.key("F12", "F12", 123);
          yield* page.until(`!${frame}`);
          expect(yield* mcp.call("snapshot", { tab })).toContain("After");
        }),
      ),
    );
  });
}
