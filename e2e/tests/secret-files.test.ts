import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { follow } from "../src/http.ts";
import * as Mcp from "../src/mcp.ts";
import * as Runner from "../src/runner.ts";
import { suite } from "../src/suite.ts";
import { openByAutomation } from "../src/workbench.ts";

const session = Runner.layer({ features: ["mcp", "uploads", "downloads"] });

const TOKEN = "xoxp-1111-2222-abcdef0123456789";
const KEY = "sk-test-0123456789";

const PAGE = `data:text/html,<title>settings</title>
  <label>User token <input id=token readonly value="${TOKEN}"></label>
  <label>API key <input id=key></label>`;

suite(session)("a secret moved between a page and the session's files", (it) => {
  let agent: Mcp.Mcp;
  let tab: number;

  it.effect("download saves a field's value as a file, and answers without it", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      agent = yield* Mcp.connect(runner.url, runner.token);
      tab = yield* openByAutomation(agent, PAGE);

      const answer = yield* agent.call("download", { tab, selector: "#token", name: "token.txt" });
      expect(answer).not.toContain(TOKEN);
      expect(JSON.parse(answer)).toEqual({
        path: "downloads/token.txt",
        size: 31,
        sha: expect.stringMatching(/^[0-9a-f]{8}$/u),
      });
      const fetched = yield* follow(
        `${runner.url}/files/downloads/token.txt?token=${runner.token}`,
        "GET",
      );
      expect(new TextDecoder().decode(fetched.bytes)).toBe(TOKEN);
    }),
  );

  it.effect("what was downloaded is left out of what the tools answer next", () =>
    Effect.gen(function* () {
      const read = yield* agent.call("eval", { tab, expression: "token.value" });
      expect(read).toBe('"[secret downloads/token.txt]"');
    }),
  );

  it.effect("download saves what an expression computes, as JSON where it is no string", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      yield* agent.call("download", { tab, expression: "({ a: [1, 2] })", name: "computed.json" });
      const fetched = yield* follow(
        `${runner.url}/files/downloads/computed.json?token=${runner.token}`,
        "GET",
      );
      expect(new TextDecoder().decode(fetched.bytes)).toBe('{"a":[1,2]}');
      const nameless = yield* Effect.flip(agent.call("download", { tab, selector: "#token" }));
      expect(nameless.reason).toMatch(/name/u);
    }),
  );

  it.effect("fill types an upload's text into a field, and answers with its length alone", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const put = yield* follow(
        `${runner.url}/uploads/key.txt?token=${runner.token}`,
        "PUT",
        new TextEncoder().encode(KEY),
      );
      expect(put.status).toBe(200);

      const filled = yield* agent.call("fill", {
        tab,
        selector: "#key",
        value_file: "uploads/key.txt",
      });
      expect(filled).not.toContain(KEY);
      expect(filled).toContain("[uploads/key.txt: 18 characters]");
    }),
  );

  it.effect("eval takes an upload's text as its arg, and answers without it", () =>
    Effect.gen(function* () {
      const same = yield* agent.call("eval", {
        tab,
        selector: "#key",
        expression: "(field, key) => field.value === key",
        arg_file: "key.txt",
      });
      expect(same).toBe("true");
      const read = yield* agent.call("eval", { tab, expression: "key.value" });
      expect(read).toBe('"[secret uploads/key.txt]"');
    }),
  );

  it.effect("a file is taken from the session's files and nowhere else", () =>
    Effect.gen(function* () {
      const outside = yield* Effect.flip(
        agent.call("fill", { tab, selector: "#key", value_file: "uploads/../token" }),
      );
      expect(outside.reason).toMatch(/not among the session's files/u);
      const both = yield* Effect.flip(
        agent.call("fill", { tab, selector: "#key", value: "x", value_file: "key.txt" }),
      );
      expect(both.reason).toMatch(/not both/u);
    }),
  );
});
