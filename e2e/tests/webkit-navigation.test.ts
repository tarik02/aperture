import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Mcp from "../src/mcp.ts";
import * as Runner from "../src/runner.ts";
import * as Site from "../src/site.ts";
import { suite } from "../src/suite.ts";

const session = Runner.layer({
  features: ["mcp"],
  args: ["--engine", "webkit", "--egress-allow", "127.0.0.1"],
});

suite(session)("WebKit navigation", (it) => {
  it.effect("a 204 on the same URL aborts the navigation and keeps the previous document", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let empty = false;
        const site = yield* Site.serve(
          Site.by(() =>
            empty
              ? Effect.succeed(HttpServerResponse.empty({ status: 204 }))
              : Site.html("<h1>Original document</h1>"),
          ),
        );
        const runner = yield* Runner.Runner;
        const mcp = yield* Mcp.connect(runner.url, runner.token);
        const [{ tab }] = yield* runner.targets;
        const navigate = mcp.call("navigate", { tab, url: `${site.url}/` });
        yield* navigate;
        empty = true;
        const failure = yield* Effect.flip(navigate);
        expect(failure.reason).toContain("was aborted");
        expect(yield* mcp.call("snapshot", { tab })).toContain("Original document");
      }),
    ),
  );
});
