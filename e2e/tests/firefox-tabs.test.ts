import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Mcp from "../src/mcp.ts";
import * as Runner from "../src/runner.ts";
import * as Site from "../src/site.ts";
import { suite } from "../src/suite.ts";
import { until } from "../src/wait.ts";
import { inTab } from "../src/workbench.ts";

const session = Runner.layer({
  features: ["mcp"],
  args: ["--engine", "firefox", "--egress-allow", "127.0.0.1"],
});

suite(session)("Firefox tabs", (it) => {
  it.effect("middle-click keeps the original tab, its own size and its console capture", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const site = yield* Site.serve(Site.html('<a href="/next">Next</a>'));
        const runner = yield* Runner.Runner;
        const mcp = yield* Mcp.connect(runner.url, runner.token);
        const [{ id, tab }] = yield* runner.targets;
        const viewport = { width: 864, height: 640, scale: 1 };
        yield* mcp.call("tabs", { action: "viewport", tab, ...viewport });
        yield* mcp.call("navigate", { tab, url: `${site.url}/` });
        yield* mcp.call("console", { action: "start", tab });
        yield* mcp.call("tabs", { action: "auto_close", tab, autoCloseAfter: 240 });
        yield* inTab(mcp, tab, 'console.log("before split"); true');
        yield* mcp.call("click", { tab, selector: "a", button: "middle" });
        const targets = yield* until(
          "both Firefox tabs in separate windows",
          runner.targets.pipe(Effect.map((all) => all.length === 2 && all)),
          "30 seconds",
        );
        expect(targets[0]).toMatchObject({ id, tab });
        expect(targets[1].tab).not.toBe(tab);
        yield* until(
          "the original viewport after window matching",
          runner.targets.pipe(
            Effect.map(
              ([first]) => first?.width === viewport.width && first.height === viewport.height,
            ),
          ),
        );
        const listed = yield* mcp
          .call("tabs", {})
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))));
        expect(listed).toContainEqual(
          expect.objectContaining({
            tab,
            target: id,
            own_size: true,
            viewport,
            auto_close: expect.objectContaining({ after: 240 }),
          }),
        );
        expect(yield* mcp.call("console", { action: "read", tab })).toContain("before split");
      }),
    ),
  );
});
