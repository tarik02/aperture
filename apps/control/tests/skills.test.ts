import * as Mcp from "@aperture-browser/e2e/src/mcp.ts";
import { suite } from "@aperture-browser/e2e/src/suite.ts";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schema from "effect/Schema";
import * as Control from "./src/control.ts";

/** The skill as the repository has it, which is what the server is to serve. */
const ROOT = new URL("../../../skills/aperture/", import.meta.url).pathname;
const SKILL = "skill://aperture/SKILL.md";
const EXTENSION = "io.modelcontextprotocol/skills";
const PROTOCOL = "2026-07-28";
const INVALID_PARAMS = -32602;

interface Written {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
}

/** Each file of the skill, as the extension has a manifest tell it. */
const written = Effect.fn("written")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const files: Written[] = [];
  for (const path of yield* fs.readDirectory(ROOT, { recursive: true })) {
    if ((yield* fs.stat(`${ROOT}${path}`)).type !== "File") {
      continue;
    }
    const bytes = yield* fs.readFile(`${ROOT}${path}`);
    const hash = new Uint8Array(
      yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    );
    const hex = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    files.push({
      uri: `skill://aperture/${path}`,
      digest: `sha256:${hex}`,
      size: bytes.byteLength,
    });
  }
  return files;
});

const textOf = (path: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(`${ROOT}${path}`));

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
  }),
);

/** The answer is JSON, or the last event of a stream of them. */
const answerIn = (body: string) =>
  body.startsWith("{")
    ? body
    : (body
        .split("\n")
        .filter((line) => line.startsWith("data: {"))
        .at(-1)
        ?.slice("data: ".length) ?? body);

/**
 * A client of the protocol the Skills extension is written against: no connection is
 * made, and each request says itself who asks and what it speaks.
 */
const ask = Effect.fn("ask")(function* (
  token: string,
  method: string,
  params: Readonly<Record<string, string>> = {},
) {
  const control = yield* Control.Control;
  const client = yield* HttpClient.HttpClient;
  const answered = yield* client.execute(
    HttpClientRequest.post(`${control.url}/mcp`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeaders({
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        "mcp-method": method,
        // The protocol has a request name what it reads beside its method.
        ...(method === "resources/read" ? { "mcp-name": params["uri"] ?? "" } : {}),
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
            "io.modelcontextprotocol/clientCapabilities": { extensions: { [EXTENSION]: {} } },
          },
        },
      }),
    ),
  );
  const body = yield* answered.text;
  return yield* Schema.decodeUnknownEffect(Answer)(answerIn(body));
});

suite(Control.layer())("the aperture skill, served over MCP", (it) => {
  let token = "";

  it.effect("a client is told the server serves skills, and where the skill is", () =>
    Effect.gen(function* () {
      token = (yield* Control.account("Ada")).token;
      const { result } = yield* ask(token, "server/discover");
      expect(result).toMatchObject({
        capabilities: { resources: {}, extensions: { [EXTENSION]: {} } },
      });
      expect((result as { instructions: string }).instructions).toContain(SKILL);
    }),
  );

  it.effect("the skill is listed with every file of it, as the repository has them", () =>
    Effect.gen(function* () {
      const manifest = yield* written();
      expect(manifest.map((file) => file.uri)).toEqual(
        expect.arrayContaining([SKILL, "skill://aperture/references/control-plane.md"]),
      );
      const { result } = yield* ask(token, "skills/list");
      expect(result).toMatchObject({
        resultType: "complete",
        ttlMs: expect.any(Number),
        cacheScope: expect.any(String),
        skills: [
          {
            uri: SKILL,
            frontmatter: {
              name: "aperture",
              description: expect.stringContaining("Operate an Aperture control plane"),
            },
          },
        ],
      });
      const [listed] = (result as { skills: [{ resources: Written[] }] }).skills;
      expect(listed.resources).toEqual(expect.arrayContaining(manifest));
      expect(listed.resources).toHaveLength(manifest.length);
    }),
  );

  it.effect("the skill is had by its URI, and one that is not served is no skill", () =>
    Effect.gen(function* () {
      const listed = yield* ask(token, "skills/list");
      const got = yield* ask(token, "skills/get", { uri: SKILL });
      expect(got.result).toMatchObject({
        resultType: "complete",
        ttlMs: expect.any(Number),
        cacheScope: expect.any(String),
        skill: (listed.result as { skills: [unknown] }).skills[0],
      });
      const none = yield* ask(token, "skills/get", { uri: "skill://elsewhere/SKILL.md" });
      expect(none.error?.code).toBe(INVALID_PARAMS);
    }),
  );

  it.effect("SKILL.md and a reference read as the repository's files", () =>
    Effect.gen(function* () {
      for (const path of ["SKILL.md", "references/control-plane.md"]) {
        const uri = `skill://aperture/${path}`;
        const { result } = yield* ask(token, "resources/read", { uri });
        expect(result).toMatchObject({
          resultType: "complete",
          contents: [{ uri, mimeType: "text/markdown", text: yield* textOf(path) }],
        });
      }
    }),
  );

  it.effect("a token for the least there is is served the same skill", () =>
    Effect.gen(function* () {
      const control = yield* Control.Control;
      const bootstrap = yield* control.as(control.bootstrapToken);
      const ada = yield* bootstrap.accounts.create({
        payload: { name: "Ada's agent", admin: false },
      });
      const narrow = yield* bootstrap.accounts.createToken({
        params: { id: ada.id },
        payload: { name: "narrow", scopes: ["sessions:read"] },
      });
      const wide = yield* ask(token, "skills/get", { uri: SKILL });
      const least = yield* ask(narrow.token, "skills/get", { uri: SKILL });
      expect(least.result).toEqual(wide.result);
    }),
  );

  it.effect("a client of an earlier protocol has the tools it had, and calls them", () =>
    Effect.gen(function* () {
      const control = yield* Control.Control;
      const agent = yield* Mcp.connect(control.url, token);
      expect(yield* agent.tools).toEqual(
        expect.arrayContaining(["sessions.list", "sessions.create", "account.get"]),
      );
      expect(yield* agent.call("account.get", {})).toContain("Ada");
    }),
  );
});
