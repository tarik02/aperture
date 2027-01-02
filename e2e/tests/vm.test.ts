import * as UrlPath from "@aperture-browser/shared/url-path";
import { make, proto } from "@aperture-browser/executor-client";
import { expect } from "@effect/vitest";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as Cdp from "../src/cdp.ts";
import * as Failures from "../src/failures.ts";
import * as Http from "../src/http.ts";
import { DidNotStart, directory, output } from "../src/process.ts";
import { program } from "../src/programs.ts";
import { suite } from "../src/suite.ts";
import { happens, until } from "../src/wait.ts";

const VM_FILES = await Effect.runPromise(
  Config.String("APERTURE_VM_FILES").pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
  ),
);
const WITHOUT_VM = VM_FILES === "";

const ServeInfo = Schema.fromJsonString(
  Schema.Struct({
    url: Schema.String,
    token: Schema.String,
  }),
);

const FrameMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      videoFrame: Schema.optional(
        Schema.Struct({
          format: Schema.String,
          keyframe: Schema.optional(Schema.Boolean),
          timeUs: Schema.String,
          data: Schema.String,
        }),
      ),
    }),
  ),
);

const CreatedTarget = Schema.Struct({ targetId: Schema.String });

const START_MOVING = `(() => {
  const box = document.body.appendChild(document.createElement("div"));
  box.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh";
  window.__moving = setInterval(() => {
    box.style.background = "hsl(" + ((Date.now() / 5) % 360) + " 80% 50%)";
  }, 16);
})()`;

const EAT_MEMORY = `(() => {
  const chunks = [];
  window.__eat = setInterval(() => {
    for (let i = 0; i < 4; i += 1) {
      chunks.push(new Uint8Array(16 * 1024 * 1024).fill(1));
    }
  }, 25);
})()`;

const startCli = Effect.fn("vm.startCli")(function* (args: readonly string[], cacheHome: string) {
  const bin = yield* program("aperture");
  const handle = yield* ChildProcess.make(bin, args, {
    env: { XDG_CACHE_HOME: cacheHome },
    extendEnv: true,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    detached: false,
    killSignal: "SIGINT",
    forceKillAfter: Duration.seconds(10),
  });
  let stdout = "";
  let stderr = "";
  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        stdout += chunk;
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        stderr += chunk;
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* Failures.witness(
    Effect.sync(() => [
      { name: `aperture-vm-${handle.pid}.stdout.log`, content: stdout },
      { name: `aperture-vm-${handle.pid}.stderr.log`, content: stderr },
    ]),
  );

  const firstLine = until(
    "aperture --vm printing its first line",
    Effect.gen(function* () {
      const idx = stdout.indexOf("\n");
      if (idx !== -1) {
        return stdout.slice(0, idx).trim();
      }
      const running = yield* handle.isRunning.pipe(Effect.orElseSucceed(() => false));
      if (!running) {
        return yield* new DidNotStart({ reason: "aperture exited early", said: stderr });
      }
      return undefined;
    }),
    "90 seconds",
  );

  const signal = (sig: ChildProcess.Signal) =>
    handle.kill({ killSignal: sig, forceKillAfter: Duration.seconds(10) }).pipe(Effect.ignore);

  return {
    pid: handle.pid,
    firstLine,
    signal,
    isRunning: handle.isRunning.pipe(Effect.orElseSucceed(() => false)),
    stderr: () => stderr,
  };
});

const childPids = (parentPid: number) =>
  output("pgrep", ["-P", String(parentPid)]).pipe(
    Effect.map((text) =>
      text
        .split(/\s+/u)
        .map((part) => Number(part.trim()))
        .filter((pid) => Number.isInteger(pid) && pid > 0),
    ),
    Effect.catch(() => Effect.succeed([] as number[])),
  );

const runDirs = Effect.fn("vm.runDirs")(function* (cacheHome: string) {
  const fs = yield* FileSystem.FileSystem;
  const dir = `${cacheHome}/aperture/gpu/runs`;
  if (!(yield* fs.exists(dir))) {
    return [] as string[];
  }
  const entries = yield* fs.readDirectory(dir);
  const dirs: string[] = [];
  for (const name of entries) {
    const info = yield* fs.stat(`${dir}/${name}`).pipe(Effect.option);
    if (Option.isSome(info) && info.value.type === "Directory") {
      dirs.push(name);
    }
  }
  return dirs;
});

const processAlive = (pid: number) => FileSystem.FileSystem.use((fs) => fs.exists(`/proc/${pid}`));

suite(Layer.empty)("local VM", (it) => {
  it.effect.skipIf(WITHOUT_VM)(
    "boots one session with --vm --vm-files and cleans up on Ctrl+C",
    () =>
      Effect.gen(function* () {
        const cache = yield* directory;
        const cli = yield* startCli(["run", "--vm", "--vm-files", VM_FILES, "--no-open"], cache);
        const line = yield* cli.firstLine;
        const parsed = new URL(line);
        const token = parsed.searchParams.get("token") ?? "";
        expect(token.length).toBe(64);
        const match = /^\/sessions\/([^/]+)\/$/u.exec(parsed.pathname);
        expect(match).not.toBeNull();
        const sessionId = match![1]!;

        const health = yield* Http.request(parsed.origin, token, "GET", "/health");
        expect(health.status).toBe(200);
        const targets = yield* Http.request(
          parsed.origin,
          token,
          "GET",
          `/sessions/${sessionId}/targets`,
        );
        expect(targets.status).toBe(200);

        const qemus = yield* until(
          "QEMU child process",
          childPids(cli.pid).pipe(Effect.map((pids) => (pids.length > 0 ? pids : undefined))),
          "10 seconds",
        );
        expect((yield* runDirs(cache)).length).toBe(1);

        yield* cli.signal("SIGINT");
        expect(
          yield* happens(
            cli.isRunning.pipe(Effect.map((running) => !running)),
            "15 seconds",
          ),
        ).toBe(true);
        for (const pid of qemus) {
          expect(
            yield* happens(
              processAlive(pid).pipe(Effect.map((alive) => !alive)),
              "10 seconds",
            ),
          ).toBe(true);
        }
        expect(yield* runDirs(cache)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(WITHOUT_VM)(
    "--vm-serve creates sessions, streams video, enforces memory limits, deletes, and cleans up after SIGKILL",
    () =>
      Effect.gen(function* () {
        const cache = yield* directory;
        const cli = yield* startCli(["run", "--vm", "--vm-files", VM_FILES, "--vm-serve"], cache);
        const served = yield* cli.firstLine.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ServeInfo)),
        );
        const client = make({ url: served.url, token: served.token });

        const sessionA = yield* client.sessions.create();
        const wsBase = served.url.replace(/^http/u, "ws");
        const socket = yield* Socket.makeWebSocket(
          UrlPath.make`${UrlPath.raw(wsBase)}/sessions/${sessionA.id}/ws?token=${served.token}`,
        );
        const reader = yield* socket.reader;
        const writer = yield* socket.writer;

        let frames = 0;
        let sawKeyframe = false;
        yield* reader.pull.pipe(
          Effect.flatMap(
            Effect.forEach(
              (chunk) =>
                typeof chunk === "string"
                  ? FrameMessage(chunk).pipe(
                      Effect.flatMap((msg) => {
                        const frame = msg.videoFrame;
                        if (frame === undefined || frame.data.length === 0) {
                          return Effect.void;
                        }
                        frames += 1;
                        if (frame.keyframe === true) {
                          sawKeyframe = true;
                        }
                        return Effect.ignore(
                          writer.write(JSON.stringify({ videoShown: { timeUs: frame.timeUs } })),
                        );
                      }),
                      Effect.ignore,
                    )
                  : Effect.void,
              { discard: true },
            ),
          ),
          Effect.forever,
          Effect.ignore,
          Effect.forkScoped,
        );
        yield* writer.write(
          JSON.stringify({
            hello: { pixels: "PIXELS_FRAMES", formats: ["VIDEO_FORMAT_H264"] },
          }),
        );

        const cdpA = yield* Cdp.connect(
          UrlPath.make`${UrlPath.raw(wsBase)}/sessions/${sessionA.id}/cdp?token=${served.token}`,
        );
        const targetA = yield* cdpA.call(
          "Target.createTarget",
          { url: "data:text/html,<body><h1>VM</h1></body>" },
          CreatedTarget,
        );
        const pageA = yield* cdpA.attach(targetA.targetId);
        yield* pageA.evaluate(START_MOVING);

        expect(
          yield* happens(
            Effect.sync(() => sawKeyframe && frames >= 5),
            "45 seconds",
          ),
        ).toBe(true);

        const sessionB = yield* client.sessions.create({
          limits: {
            memoryBytes: 384n * 1024n * 1024n,
            swapBytes: 0n,
          },
        });
        const cdpB = yield* Cdp.connect(
          UrlPath.make`${UrlPath.raw(wsBase)}/sessions/${sessionB.id}/cdp?token=${served.token}`,
        );
        const targetB = yield* cdpB.call(
          "Target.createTarget",
          { url: "data:text/html,<body><h1>OOM</h1></body>" },
          CreatedTarget,
        );
        const pageB = yield* cdpB.attach(targetB.targetId);
        yield* Effect.ignore(pageB.evaluate(EAT_MEMORY));

        expect(
          yield* happens(
            client.sessions
              .get(sessionB.id)
              .pipe(
                Effect.map(
                  (info) =>
                    (info.usage?.oomKills ?? 0n) > 0n || info.state === proto.SessionState.FAILED,
                ),
              ),
            "45 seconds",
          ),
        ).toBe(true);

        const health = yield* Http.request(served.url, served.token, "GET", "/health");
        expect(health.status).toBe(200);
        expect(yield* pageA.evaluate("1 + 1", Schema.Number)).toBe(2);

        yield* client.sessions.delete(sessionB.id);
        yield* client.sessions.delete(sessionA.id);
        expect(yield* client.sessions.list()).toEqual([]);

        const qemus = yield* until(
          "QEMU child process",
          childPids(cli.pid).pipe(Effect.map((pids) => (pids.length > 0 ? pids : undefined))),
          "10 seconds",
        );
        const beforeKill = yield* runDirs(cache);
        expect(beforeKill.length).toBe(1);

        yield* cli.signal("SIGKILL");
        expect(
          yield* happens(
            cli.isRunning.pipe(Effect.map((running) => !running)),
            "10 seconds",
          ),
        ).toBe(true);
        for (const pid of qemus) {
          expect(
            yield* happens(
              processAlive(pid).pipe(Effect.map((alive) => !alive)),
              "10 seconds",
            ),
          ).toBe(true);
        }
        expect(yield* runDirs(cache)).toEqual(beforeKill);

        const next = yield* startCli(["run", "--vm", "--vm-files", VM_FILES, "--vm-serve"], cache);
        yield* next.firstLine;
        const duringNext = yield* runDirs(cache);
        expect(duringNext.length).toBe(1);
        expect(duringNext[0]).not.toBe(beforeKill[0]);

        yield* next.signal("SIGINT");
        expect(
          yield* happens(
            next.isRunning.pipe(Effect.map((running) => !running)),
            "15 seconds",
          ),
        ).toBe(true);
        expect(yield* runDirs(cache)).toEqual([]);
      }).pipe(Effect.scoped),
  );
});
