import { suite } from "@aperture-browser/e2e/src/suite.ts";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schema from "effect/Schema";
import * as Control from "./src/control.ts";

const ROOT = new URL("../../../skills/aperture/", import.meta.url).pathname;
const SKILL = "skill://aperture/SKILL.md";
const EXTENSION = "io.modelcontextprotocol/skills";
const PROTOCOL = "2026-07-28";

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.optional(Schema.Any),
    error: Schema.optional(Schema.Struct({ code: Schema.Number })),
  }),
);

/** A request of the protocol the Skills extension is written against, which needs no connection. */
const ask = Effect.fn("ask")(function* (
  token: string,
  method: string,
  params: Readonly<Record<string, string>> = {},
) {
  const control = yield* Control.Control;
  const answered = yield* HttpClient.execute(
    HttpClientRequest.post(`${control.url}/mcp`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeaders({
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        "mcp-method": method,
        ...(params["uri"] === undefined ? {} : { "mcp-name": params["uri"] }),
      }),
      HttpClientRequest.bodyJsonUnsafe({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL,
            "io.modelcontextprotocol/clientInfo": { name: "checks", version: "0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    ),
  );
  return yield* Schema.decodeUnknownEffect(Answer)(yield* answered.text);
});

suite(Control.layer())("the aperture skill, served over MCP", (it) => {
  it.effect("a client finds the skill, and reads it as the repository has it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { token } = yield* Control.account("Ada");

      const discovered = yield* ask(token, "server/discover");
      expect(discovered.result.capabilities.extensions).toHaveProperty([EXTENSION]);
      expect(discovered.result.instructions).toContain(SKILL);

      const listed = yield* ask(token, "skills/list");
      const [skill] = listed.result.skills;
      expect(skill).toMatchObject({ uri: SKILL, frontmatter: { name: "aperture" } });
      const files = yield* fs.readDirectory(ROOT, { recursive: true });
      for (const path of ["SKILL.md", "references/control-plane.md"]) {
        expect(files).toContain(path);
        const bytes = yield* fs.readFile(`${ROOT}${path}`);
        const hash = new Uint8Array(
          yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
        );
        const hex = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
        const uri = `skill://aperture/${path}`;
        expect(skill.resources).toContainEqual({
          uri,
          digest: `sha256:${hex}`,
          size: bytes.length,
        });
        const read = yield* ask(token, "resources/read", { uri });
        expect(read.result.contents[0].text).toBe(new TextDecoder().decode(bytes));
      }

      expect((yield* ask(token, "skills/get", { uri: SKILL })).result.skill).toEqual(skill);
      expect((yield* ask(token, "skills/get", { uri: "skill://none/SKILL.md" })).error?.code).toBe(
        -32602,
      );
    }),
  );
});
