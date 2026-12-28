import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpMethod } from "effect/http/HttpMethod";
import * as Schema from "effect/Schema";
import * as Cdp from "../src/cdp.ts";
import { request } from "../src/http.ts";
import { run } from "../src/process.ts";
import { program } from "../src/programs.ts";
import * as Runner from "../src/runner.ts";
import { suite } from "../src/suite.ts";
import * as Tickets from "../src/tickets.ts";
import { happens, until } from "../src/wait.ts";

const session = Tickets.layer({
  features: ["sound", "uploads", "downloads", "recordings", "clipboard", "mcp", "cdp", "tunnel"],
});

/** A request and the status it is to be answered with. */
type Answered = readonly [method: HttpMethod, path: string, status: number, body?: unknown];

/** Asks each with the token, and expects each answered as said. */
const answers = (token: string, all: readonly Answered[]) =>
  Effect.gen(function* () {
    const runner = yield* Runner.Runner;
    for (const [method, path, status, body] of all) {
      const answer = yield* request(runner.url, token, method, path, body);
      expect(answer.status, `${method} ${path}`).toBe(status);
    }
  });

/** Asks as tus does, with the ticket, and tells where an upload is and how far it came. */
const tus = Effect.fn("tus")(function* (
  token: string,
  method: HttpMethod,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
) {
  const runner = yield* Runner.Runner;
  const client = yield* HttpClient.HttpClient;
  const asked = HttpClientRequest.make(method)(`${runner.url}${path}`).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClientRequest.setHeaders({ "tus-resumable": "1.0.0", ...headers }),
    body === undefined
      ? (bare) => bare
      : HttpClientRequest.bodyText(body, "application/offset+octet-stream"),
  );
  const answered = yield* client.execute(asked);
  return {
    status: answered.status,
    text: yield* answered.text,
    location: answered.headers["location"] ?? "",
    offset: answered.headers["upload-offset"],
  };
});

/** What makes an upload of `length` bytes of the file `name`. */
const madeOf = (name: string, length: number) => ({
  "upload-length": String(length),
  "upload-metadata": `filename ${btoa(name)}`,
});

/** What goes with the piece of an upload at `offset`. */
const piece = (offset: number) => ({ "upload-offset": String(offset) });

/** Asks for a new tab, as the workbench's button does. */
const newTab = { go: { url: "", newTab: true } };

suite(session)("tickets into a session served on its own", (it) => {
  it.effect("a ticket with no access watches, and does nothing else", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      yield* answers(yield* tickets.ticket({}), [
        ["GET", "/targets", 200],
        ["GET", "/targets/1/preview.png", 200],
        ["PUT", "/targets/1/mode", 403, { mode: "mobile" }],
        ["POST", "/targets", 403, {}],
        ["DELETE", "/targets/1", 403],
        ["GET", "/", 200],
        ["GET", "/recordings", 403],
        ["POST", "/screenshots", 403],
        ["GET", "/uploads", 403],
        ["PUT", "/uploads/a.txt", 403, "x"],
        ["GET", "/downloads", 403],
        ["PUT", "/proxy", 403, {}],
        ["POST", "/mcp", 403, {}],
        ["GET", "/cdp/json/version", 403],
        ["GET", "/files/recordings/x", 403],
        ["GET", "/files/anything", 403],
      ]);
    }),
  );

  it.effect("a ticket that reads an area lists what is there, and changes nothing", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const reader = yield* tickets.ticket({ recordings: "r", uploads: "r", downloads: "r" });
      yield* answers(reader, [
        ["GET", "/recordings", 200],
        ["GET", "/screenshots", 200],
        ["POST", "/screenshots", 403],
        ["POST", "/recordings", 403, {}],
        ["GET", "/uploads", 200],
        ["PUT", "/uploads/a.txt", 403, "x"],
        ["GET", "/downloads", 200],
      ]);
    }),
  );

  it.effect("a ticket that writes an area changes it, and reads it only if it says so", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const writer = yield* tickets.ticket({ recordings: "rw", uploads: "w", cdp: "w", mcp: "w" });
      yield* answers(writer, [
        ["POST", "/screenshots", 201],
        ["PUT", "/uploads/a.txt", 200, "x"],
        ["GET", "/uploads", 403],
        ["DELETE", "/uploads/a.txt", 204],
        ["GET", "/cdp/json/version", 200],
        ["PUT", "/proxy", 403, {}],
      ]);
    }),
  );

  it.effect("a ticket for another session is refused", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const elsewhere = yield* tickets.ticket({ recordings: "rw" }, { sid: "other" });
      yield* answers(elsewhere, [["GET", "/targets", 403]]);
    }),
  );

  it.effect("a ticket that names a route is good there, and nowhere else in the session", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const runner = yield* Runner.Runner;
      yield* answers(runner.token, [["PUT", "/uploads/linked.txt", 200, "x"]]);
      const one = yield* tickets.ticket({ uploads: "r" }, { path: "/files/uploads/linked.txt" });
      yield* answers(one, [
        ["GET", "/files/uploads/linked.txt", 200],
        ["GET", "/files/uploads/other.txt", 403],
        ["GET", "/uploads", 403],
        // Nor what any ticket into the session gives.
        ["GET", "/targets", 403],
        ["GET", "/", 403],
      ]);
      // What its access does not give is not given at its route either.
      const without = yield* tickets.ticket({}, { path: "/files/uploads/linked.txt" });
      yield* answers(without, [["GET", "/files/uploads/linked.txt", 403]]);
      const put = yield* tickets.ticket({ uploads: "w" }, { path: "/uploads/put.txt" });
      yield* answers(put, [
        ["PUT", "/uploads/put.txt", 200, "x"],
        ["PUT", "/uploads/linked.txt", 403, "x"],
        ["GET", "/files/uploads/put.txt", 403],
      ]);
    }),
  );

  it.effect("a link to put one file sends that file a piece at a time, and nothing else", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const link = { path: "/uploads/big%20one.bin" };
      const ada = yield* tickets.ticket({ uploads: "w" }, link);
      const made = yield* tus(ada, "POST", "/uploads", madeOf("big one.bin", 6));
      expect(made.status, made.text).toBe(201);
      const own = made.location;
      expect(own).toMatch(/^uploads\/resumable\/[0-9a-f]{32}$/u);
      expect((yield* tus(ada, "PATCH", `/${own}`, piece(0), "abc")).status).toBe(204);
      expect((yield* tus(ada, "HEAD", `/${own}`)).offset).toBe("3");
      // Another upload of the same file is one of its own, and leaves this one as it was.
      const other = (yield* tus(ada, "POST", "/uploads", madeOf("big one.bin", 6))).location;
      expect(other).not.toBe(own);
      expect((yield* tus(ada, "PATCH", `/${other}`, piece(0), "xyz")).status).toBe(204);
      // A link made again for the same file goes on with the upload it names.
      const again = yield* tickets.ticket({ uploads: "w" }, link);
      expect((yield* tus(again, "HEAD", `/${own}`)).offset).toBe("3");
      const done = yield* tus(again, "PATCH", `/${own}`, piece(3), "def");
      expect(done.status, done.text).toBe(200);
      const runner = yield* Runner.Runner;
      const fs = yield* FileSystem.FileSystem;
      expect(yield* fs.readFileString(`${runner.files}/uploads/big one.bin`)).toBe("abcdef");

      // No other file, and none it does not name.
      expect((yield* tus(ada, "POST", "/uploads", madeOf("other.bin", 3))).status).toBe(403);
      expect((yield* tus(ada, "POST", "/uploads", { "upload-length": "3" })).status).toBe(403);
      // No upload but its own: someone else's link to the same file makes one of theirs.
      const bob = yield* tickets.ticket({ uploads: "w" }, { ...link, sub: "bob" });
      const theirs = (yield* tus(bob, "POST", "/uploads", madeOf("big one.bin", 3))).location;
      expect(theirs).not.toBe(own);
      expect((yield* tus(ada, "HEAD", `/${theirs}`)).status).toBe(403);
      expect((yield* tus(ada, "PATCH", `/${theirs}`, piece(0), "abc")).status).toBe(403);
      // It reads nothing and gives nothing up, not even of its own upload.
      yield* answers(ada, [
        ["GET", `/${own}`, 403],
        ["DELETE", `/${own}`, 403],
        ["GET", "/uploads", 403],
        ["OPTIONS", "/uploads", 403],
        ["GET", "/files/uploads/big%20one.bin", 403],
      ]);
      // A link that reads the file sends nothing.
      const reads = yield* tickets.ticket({ uploads: "r" }, link);
      expect((yield* tus(reads, "POST", "/uploads", madeOf("big one.bin", 3))).status).toBe(403);
    }),
  );

  it.effect("a link that ran out makes no upload, and goes on with one whose pieces come", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const runner = yield* Runner.Runner;
      const fs = yield* FileSystem.FileSystem;
      const link = { path: "/uploads/long.bin", sub: "lin" };
      const good = yield* tickets.ticket({ uploads: "w" }, link);
      const own = (yield* tus(good, "POST", "/uploads", madeOf("long.bin", 6))).location;
      expect((yield* tus(good, "PATCH", `/${own}`, piece(0), "abc")).status).toBe(204);

      const ranOut = yield* tickets.ticket(
        { uploads: "w" },
        { ...link, exp: yield* Tickets.fromNow(-600) },
      );
      expect((yield* tus(ranOut, "POST", "/uploads", madeOf("long.bin", 6))).status).toBe(401);
      expect((yield* tus(ranOut, "PUT", "/uploads/long.bin")).status).toBe(401);
      expect((yield* tus(ranOut, "HEAD", `/${own}`)).offset).toBe("3");
      const done = yield* tus(ranOut, "PATCH", `/${own}`, piece(3), "def");
      expect(done.status, done.text).toBe(200);
      expect(yield* fs.readFileString(`${runner.files}/uploads/long.bin`)).toBe("abcdef");

      // One left lying idle is the link's no more.
      const left = (yield* tus(good, "POST", "/uploads", madeOf("long.bin", 6))).location;
      expect((yield* tus(good, "PATCH", `/${left}`, piece(0), "abc")).status).toBe(204);
      const id = left.split("/").at(-1) ?? "";
      const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      for (const kept of [`.${id}.upload`, `.${id}.upload.json`]) {
        yield* fs.utimes(`${runner.files}/uploads/${kept}`, longAgo, longAgo);
      }
      expect((yield* tus(ranOut, "HEAD", `/${left}`)).status).toBe(403);
      expect((yield* tus(ranOut, "PATCH", `/${left}`, piece(3), "def")).status).toBe(403);
      // While a link that is good goes on with it.
      expect((yield* tus(good, "PATCH", `/${left}`, piece(3), "def")).status).toBe(200);
    }),
  );

  it.effect("`aperture upload --url` puts a file at a link, a piece at a time", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const runner = yield* Runner.Runner;
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const local = `${dir}/local name.bin`;
      const bytes = new Uint8Array(3 * 1024 * 1024 + 17).map((_, at) => (at * 7) % 251);
      yield* fs.writeFile(local, bytes);
      const ticket = yield* tickets.ticket(
        { uploads: "w" },
        { path: "/uploads/put%20by%20cli.bin" },
      );
      const cli = yield* run(
        yield* program("aperture"),
        [
          "upload",
          "--url",
          `${runner.url}/uploads/put%20by%20cli.bin?token=${ticket}`,
          "--chunk-size",
          "1MiB",
          local,
        ],
        // Nothing the CLI was logged in to, or told elsewhere, is what lets it in.
        { XDG_CACHE_HOME: dir, XDG_CONFIG_HOME: dir, APERTURE_TOKEN: "" },
      );
      yield* until(
        "the upload ending",
        cli.running.pipe(Effect.map((running) => !running)),
        "60 seconds",
      );
      expect(cli.said()).toContain("uploads/put by cli.bin\n");
      const put = yield* fs.readFile(`${runner.files}/uploads/put by cli.bin`);
      expect(put.length).toBe(bytes.length);
      expect(put.every((byte, at) => byte === bytes[at])).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("what the browser keeps for its sites is whose its DevTools endpoint is", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      yield* answers(yield* tickets.ticket({ cdp: "w" }), [["POST", "/storage-state", 200, {}]]);
      const others = yield* tickets.ticket({ mcp: "rw", input: "rw", uploads: "rw", proxy: "rw" });
      yield* answers(others, [
        ["POST", "/storage-state", 403, {}],
        ["PUT", "/storage-state", 403, {}],
      ]);
    }),
  );

  it.effect("a ticket that ran out is refused", () =>
    Effect.gen(function* () {
      const tickets = yield* Tickets.Tickets;
      const ranOut = yield* tickets.ticket({}, { exp: yield* Tickets.fromNow(-600) });
      yield* answers(ranOut, [["GET", "/targets", 401]]);
    }),
  );

  it.effect("the operator's token does anything", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      yield* answers(runner.token, [
        ["GET", "/recordings", 200],
        ["GET", "/uploads", 200],
      ]);
    }),
  );

  it.effect("the session socket tells a client what its ticket grants", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const ticket = yield* tickets.ticket({ sound: "r", tabs: "w", input: "w" });
      const member = yield* Tickets.join(runner, ticket);

      const features = yield* Schema.decodeUnknownEffect(Tickets.Features)(member.seen["features"]);
      expect(features.sound?.read).toBe(true);
      expect(features.tabs?.write).toBe(true);
      expect(features.input?.write).toBe(true);
      expect(features.clipboard?.read ?? false).toBe(false);
      expect(features.recordings?.write ?? false).toBe(false);
      expect(features.lease?.write ?? false).toBe(false);
    }),
  );

  it.effect("a member is called what its ticket says, and by its subject without a name", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;

      const named = yield* Tickets.join(runner, yield* tickets.ticket({}));
      expect((yield* named.self).name).toBe("Ada");

      const unnamed = yield* Tickets.join(runner, yield* tickets.ticket({}, { name: undefined }));
      expect((yield* unnamed.self).name).toBe("ada");
    }),
  );

  it.effect("what a ticket grants is the role its holder has among the members", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const roleWith = (access: Tickets.Access) =>
        tickets.ticket(access).pipe(
          Effect.flatMap((ticket) => Tickets.join(runner, ticket)),
          Effect.flatMap((member) => member.self),
          Effect.map((self) => self.role),
        );

      expect(yield* roleWith({})).toBe("ROLE_VIEW");
      expect(yield* roleWith({ sound: "r", tabs: "w", input: "w" })).toBe("ROLE_CONTROL");
      expect(yield* roleWith({ input: "w", lease: "w" })).toBe("ROLE_ADMIN");
    }),
  );

  it.effect("whoever the operator dismisses is put out of the session, and nobody else", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const guest = yield* Tickets.join(runner, yield* tickets.ticket({}, { sub: "share:one" }));
      const other = yield* Tickets.join(runner, yield* tickets.ticket({}, { sub: "share:two" }));

      // It is the operator's to ask, and no ticket's.
      yield* answers(yield* tickets.ticket({ input: "rw", lease: "rw" }), [
        ["DELETE", "/callers/share%3Aone", 403],
      ]);
      expect(guest.closed()).toBe(false);
      // DevTools reads all the browser has: whoever is put out is put out of it as well.
      const devtools = (subject: string) =>
        Effect.gen(function* () {
          const ticket = yield* tickets.ticket({ cdp: "rw" }, { sub: subject });
          const cdp = yield* Cdp.connect(`${runner.url.replace("http", "ws")}/cdp?token=${ticket}`);
          yield* cdp.call("Browser.getVersion");
          return cdp;
        });
      const guestTools = yield* devtools("share:one");
      const otherTools = yield* devtools("share:two");

      yield* answers(runner.token, [["DELETE", "/callers/share%3Aone", 204]]);
      yield* until(
        "the dismissed one's socket ending",
        Effect.sync(() => guest.closed()),
      );
      yield* until(
        "the dismissed one's DevTools ending",
        Effect.isFailure(guestTools.call("Browser.getVersion")),
      );
      yield* otherTools.call("Browser.getVersion");
      expect(
        yield* happens(
          Effect.sync(() => other.closed()),
          "1 second",
        ),
      ).toBe(false);
    }),
  );

  it.effect("a socket ends when its ticket says what let its holder in does", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const brief = yield* Tickets.join(
        runner,
        yield* tickets.ticket({}, { until: yield* Tickets.fromNow(2) }),
      );
      const staying = yield* Tickets.join(runner, yield* tickets.ticket({}));
      expect(brief.closed()).toBe(false);
      yield* until(
        "the socket ending when its ticket said",
        Effect.sync(() => brief.closed()),
        "10 seconds",
      );
      expect(staying.closed()).toBe(false);
    }),
  );

  it.effect("with tabs:w a new tab opens, and what was done is not answered", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const member = yield* Tickets.join(runner, yield* tickets.ticket({ tabs: "w", input: "w" }));
      const before = (yield* runner.targets).length;

      yield* member.send(newTab);
      const opened = yield* happens(
        runner.targets.pipe(Effect.map((targets) => targets.length === before + 1)),
      );
      expect(opened).toBe(true);
      expect(member.failures).toEqual([]);
    }),
  );

  it.effect("a page that is not on the web is answered as failed", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const member = yield* Tickets.join(runner, yield* tickets.ticket({ tabs: "w", input: "w" }));

      yield* member.send({ go: { url: "about:blank" } });
      const failure = yield* until(
        "the session answering",
        Effect.sync(() => member.failures[0]),
      );
      expect(failure.asked).toBe("ASKED_GO");
      expect(failure.reason).not.toBe("");
    }),
  );

  it.effect("files chosen without uploads:w are answered as failed", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const member = yield* Tickets.join(runner, yield* tickets.ticket({ tabs: "w", input: "w" }));

      yield* member.send({ filesChosen: { id: 1, files: ["nothing.txt"] } });
      const failure = yield* until(
        "the session answering",
        Effect.sync(() => member.failures[0]),
      );
      expect(failure.asked).toBe("ASKED_FILES_CHOSEN");
      expect(failure.reason).not.toBe("");
    }),
  );

  it.effect("without tabs:w no tab opens, and the client is told so", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const tickets = yield* Tickets.Tickets;
      const member = yield* Tickets.join(runner, yield* tickets.ticket({ input: "w" }));
      const before = (yield* runner.targets).length;

      yield* member.send(newTab);
      const failure = yield* until(
        "the session answering",
        Effect.sync(() => member.failures[0]),
      );
      expect(failure.asked).toBe("ASKED_GO");
      expect(failure.reason).not.toBe("");
      expect((yield* runner.targets).length).toBe(before);
    }),
  );
});
