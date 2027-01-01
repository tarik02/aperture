import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Mcp from "../src/mcp.ts";
import * as Runner from "../src/runner.ts";
import * as Site from "../src/site.ts";
import { suite } from "../src/suite.ts";
import { inTab } from "../src/workbench.ts";

const script = (body: string) =>
  Effect.succeed(HttpServerResponse.text(body, { contentType: "text/javascript" }));

const page = Site.by(({ url }) => {
  if (url === "/worker.js") return script("postMessage(navigator.onLine)");
  if (url === "/service.js") {
    return script("onmessage = event => event.source.postMessage(navigator.onLine)");
  }
  return Site.html(`<iframe srcdoc="hello"></iframe>
    <script>
      window.online = (async () => {
        const worker = new Worker('/worker.js');
        const dedicated = await new Promise(resolve => worker.onmessage = e => resolve(e.data));
        worker.terminate();
        await navigator.serviceWorker.register('/service.js');
        const { active } = await navigator.serviceWorker.ready;
        const service = await new Promise(resolve => {
          navigator.serviceWorker.onmessage = e => resolve(e.data);
          active.postMessage('online?');
        });
        return { document: navigator.onLine, frame: frames[0].navigator.onLine, dedicated, service };
      })();
    </script>`);
});

for (const engine of ["chromium", "firefox", "webkit"]) {
  const session = Runner.layer({
    features: ["mcp"],
    args: ["--engine", engine, "--egress-allow", "127.0.0.1"],
  });
  suite(session)(`${engine} with proxied TCP and no UDP`, (it) => {
    it.effect("reports online in documents and workers", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const site = yield* Site.serve(page);
          const runner = yield* Runner.Runner;
          const mcp = yield* Mcp.connect(runner.url, runner.token);
          const [{ tab }] = yield* runner.targets;
          yield* mcp.call("navigate", { tab, url: `${site.url}/` });
          expect(yield* inTab(mcp, tab, "window.online")).toEqual({
            document: true,
            frame: true,
            dedicated: true,
            service: true,
          });
        }),
      ),
    );
  });
}
