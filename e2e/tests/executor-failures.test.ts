import { expect } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ExecutorLive from "../src/executor.ts";
import { Executor } from "../src/executor.ts";
import { scrape } from "../src/metrics.ts";
import * as Node from "../src/node.ts";
import { freePort, kill } from "../src/process.ts";
import { cookiesLeft, leaveCookie } from "../src/profile.ts";
import { suite } from "../src/suite.ts";
import { happens } from "../src/wait.ts";

const node = Node.layer({ features: ["cdp"] });

/** How long the processes of a session that failed get to be gone. */
const GONE_WITHIN = "5 seconds";

suite(node)("a session whose processes die", (it) => {
  let session: string;

  /** Whether no process of the session is left, once what was ending had time to end. */
  const leftNoProcess = Effect.gen(function* () {
    const executor = yield* Executor;
    return yield* happens(
      Node.processesOf(executor, session).pipe(Effect.map((left) => left.length === 0)),
      GONE_WITHIN,
    );
  });

  it.effect("a browser that dies takes the session down, and the session says so", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      session = (yield* executor.client.sessions.create()).id;
      yield* leaveCookie(executor, session, "kept");
      // A browser that is killed loses what it had not written yet. One that is suspended
      // has written its cookies, which is the profile the session is to resume with.
      yield* executor.client.sessions.suspend(session);
      yield* executor.client.sessions.resume(session);

      const browser = yield* Node.browserOf(executor, session);
      expect(browser).toBeDefined();
      yield* kill(browser!.pid);

      const failed = yield* Node.inState(executor, session, Node.SessionState.FAILED);
      expect(failed.failure).toMatch(/browser exited/u);
    }),
  );

  it.effect("the processes of a session whose browser died are gone", () =>
    Effect.gen(function* () {
      expect(yield* leftNoProcess).toBe(true);
    }),
  );

  it.effect("a session resumes after the failure with its profile", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      yield* executor.client.sessions.resume(session);
      expect(yield* cookiesLeft(executor, session)).toEqual(["kept"]);
    }),
  );

  it.effect("a runner that is killed leaves the session failed", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      yield* kill(yield* Node.runnerOf(executor, session));

      const failed = yield* Node.inState(executor, session, Node.SessionState.FAILED);
      expect(failed.state).toBe(Node.SessionState.FAILED);
    }),
  );

  it.effect("and takes its browser and desktop with it", () =>
    Effect.gen(function* () {
      expect(yield* leftNoProcess).toBe(true);
    }),
  );
});

class MetricsAt extends Context.Service<MetricsAt, string>()("@aperture-browser/e2e/MetricsAt") {}

const meteredNode = Layer.unwrap(
  Effect.gen(function* () {
    const port = yield* freePort;
    return Layer.merge(
      ExecutorLive.layer({ env: { APERTURE_METRICS_LISTEN: `127.0.0.1:${port}` } }),
      Layer.succeed(MetricsAt, `http://127.0.0.1:${port}/metrics`),
    );
  }),
);

suite(meteredNode)("what a node tells Prometheus", (it) => {
  it.effect(
    "its sessions, what became of them and the node itself, as the text format has it",
    () =>
      Effect.gen(function* () {
        const executor = yield* ExecutorLive.Executor;
        const url = yield* MetricsAt;
        const session = yield* executor.client.sessions.create();

        const started = yield* scrape(url);
        expect(started.invalid).toEqual([]);
        expect(started.contentType).toContain("text/plain; version=0.0.4");
        expect(started.types).toMatchObject({
          aperture_sessions: "gauge",
          aperture_session_events_total: "counter",
          aperture_session_start_duration_seconds: "histogram",
          aperture_storage_size_bytes: "gauge",
          aperture_storage_available_bytes: "gauge",
          aperture_build_info: "gauge",
        });
        expect(started.series).toContain('aperture_sessions{status="running"} 1');
        expect(started.series).toContain('aperture_session_events_total{event="created"} 1');
        expect(started.series).toContain('aperture_session_events_total{event="started"} 1');
        expect(started.series).toContain(
          'aperture_session_start_duration_seconds_count{kind="create"} 1',
        );
        // It registers with no control plane, which it would tell of its keepalives.
        expect(Object.keys(started.types)).not.toContain("aperture_node_up");

        yield* executor.client.sessions.suspend(session.id);
        const suspended = yield* scrape(url);
        expect(suspended.series).toContain('aperture_sessions{status="suspended"} 1');
        expect(suspended.series).toContain('aperture_session_events_total{event="suspended"} 1');

        yield* executor.client.sessions.delete(session.id);
        const deleted = yield* scrape(url);
        expect(deleted.series).toContain('aperture_session_events_total{event="deleted"} 1');
        expect(deleted.series).toContain('aperture_sessions{status="suspended"} 0');
      }),
  );
});
