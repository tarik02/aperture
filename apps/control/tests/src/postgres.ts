import {
  DidNotStart,
  directory,
  freePort,
  type Program,
  run,
} from "@aperture-browser/e2e/src/process.ts";
import { type TimedOut, until } from "@aperture-browser/e2e/src/wait.ts";
import * as Worker from "@aperture-browser/e2e/src/worker.ts";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Str from "effect/String";
import { Pool } from "pg";
import * as Database from "../../src/database.ts";
import { migrateAuth } from "../../src/identity/layer.ts";

export interface PostgresService {
  /** An empty database of the suite's own, or cloned from `aperture_template` when `migrated`. */
  readonly url: string;
  /** Whether control-plane and auth tables are already migrated in this database. */
  readonly migrated?: boolean;
  /** Has the server end: nobody is connected to it then, and nobody connects. */
  readonly stops: Effect.Effect<void>;
  /** Starts the server that was stopped again, on what it kept, at the address it had. */
  readonly starts: Effect.Effect<void, DidNotStart | TimedOut>;
}

/** Whether a program that is run for what it does did it. */
const succeeds = (program: string, args: ReadonlyArray<string>) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.exitCode(
      ChildProcess.make(program, args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }),
    ),
  ).pipe(Effect.map((code) => code === 0));

/**
 * A dedicated PostgreSQL server on a directory of its own, for checks that stop and start
 * the database itself.
 */
export const isolated = Effect.gen(function* () {
  const dir = yield* directory;
  const data = `${dir}/data`;
  const port = yield* freePort;
  const made = yield* succeeds("initdb", [
    "--pgdata",
    data,
    "--username",
    "postgres",
    "--auth",
    "trust",
    "--encoding",
    "UTF8",
    "--no-sync",
  ]);
  if (!made) {
    return yield* new DidNotStart({ reason: `initdb made no database in ${data}`, said: "" });
  }
  const lasting = yield* Effect.context<
    Scope.Scope | FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
  >();
  const serves = Effect.gen(function* () {
    const server = yield* run("postgres", [
      "-D",
      data,
      "-c",
      "listen_addresses=127.0.0.1",
      "-c",
      `port=${port}`,
      "-c",
      `unix_socket_directories=${dir}`,
      // What a check wrote is for nobody once the check is over.
      "-c",
      "fsync=off",
    ]);
    // Asked to end at once: it would wait for whoever is still connected otherwise.
    yield* Effect.addFinalizer(() => server.ends("SIGINT"));
    yield* until(
      "the database taking connections",
      succeeds("pg_isready", ["--host", "127.0.0.1", "--port", String(port)]),
      "30 seconds",
    );
    return server;
  });
  let server = yield* serves;
  return {
    url: `postgres://postgres@127.0.0.1:${port}/postgres`,
    migrated: false,
    stops: Effect.suspend(() => server.ends("SIGINT")),
    starts: serves.pipe(
      Effect.tap((started) => Effect.sync(() => (server = started))),
      Effect.asVoid,
      Effect.catchTag("PlatformError", (error) =>
        Effect.fail(new DidNotStart({ reason: error.message, said: "" })),
      ),
      Effect.provide(lasting),
    ),
  } satisfies PostgresService;
});

interface SharedServer {
  readonly port: number;
  readonly server: Program;
  readonly adminPool: Pool;
}

const TEMPLATE_DB = "aperture_template";
let sharedServer: SharedServer | undefined;
let templatePrepared = false;
const serverLock = Semaphore.makeUnsafe(1);
const templateLock = Semaphore.makeUnsafe(1);

const quietPool = (connectionString: string, max?: number) => {
  const pool = new Pool({ connectionString, ...(max === undefined ? {} : { max }) });
  // Dropping or stopping databases while idle clients remain open emits FATAL 57P01 on the pool.
  pool.on("error", () => {});
  return pool;
};

const ensureServer = serverLock.withPermits(1)(
  Effect.gen(function* () {
    if (sharedServer !== undefined && (yield* sharedServer.server.running)) {
      return sharedServer;
    }
    sharedServer = undefined;
    templatePrepared = false;
    const workerScope = yield* Worker.scope;
    const started = yield* Effect.gen(function* () {
      yield* Scope.addFinalizerExit(workerScope, () =>
        Effect.sync(() => {
          sharedServer = undefined;
          templatePrepared = false;
        }),
      );
      const dir = yield* directory;
      const data = `${dir}/data`;
      const port = yield* freePort;
      const made = yield* succeeds("initdb", [
        "--pgdata",
        data,
        "--username",
        "postgres",
        "--auth",
        "trust",
        "--encoding",
        "UTF8",
        "--no-sync",
      ]);
      if (!made) {
        return yield* new DidNotStart({ reason: `initdb made no database in ${data}`, said: "" });
      }
      const server = yield* run("postgres", [
        "-D",
        data,
        "-c",
        "listen_addresses=127.0.0.1",
        "-c",
        `port=${port}`,
        "-c",
        `unix_socket_directories=${dir}`,
        "-c",
        "fsync=off",
        "-c",
        "synchronous_commit=off",
        "-c",
        "full_page_writes=off",
        "-c",
        "max_connections=200",
      ]);
      yield* Effect.addFinalizer(() => server.ends("SIGINT"));
      yield* until(
        "the database taking connections",
        succeeds("pg_isready", ["--host", "127.0.0.1", "--port", String(port)]),
        "30 seconds",
      );
      const adminPool = yield* Effect.acquireRelease(
        Effect.sync(() => quietPool(`postgres://postgres@127.0.0.1:${port}/postgres`, 4)),
        (pool) => Effect.promise(() => pool.end().catch(() => {})),
      );
      return { port, server, adminPool };
    }).pipe(Scope.provide(workerScope));
    sharedServer = started;
    return started;
  }),
);

const ensureTemplate = (server: SharedServer) =>
  templateLock.withPermits(1)(
    Effect.gen(function* () {
      if (templatePrepared) {
        return TEMPLATE_DB;
      }
      const templateUrl = `postgres://postgres@127.0.0.1:${server.port}/${TEMPLATE_DB}`;
      yield* Effect.promise(() => server.adminPool.query(`CREATE DATABASE "${TEMPLATE_DB}"`));
      yield* Database.migrate.pipe(
        Effect.provide(
          PgClient.layer({
            url: Redacted.make(templateUrl),
            applicationName: "aperture-control",
            transformResultNames: Str.snakeToCamel,
          }),
        ),
        Effect.scoped,
      );
      yield* Effect.acquireUseRelease(
        Effect.sync(() => quietPool(templateUrl)),
        (pool) => Effect.promise(() => migrateAuth(pool)),
        (pool) => Effect.promise(() => pool.end().catch(() => {})),
      );
      yield* Effect.promise(() =>
        server.adminPool.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [TEMPLATE_DB],
        ),
      );
      templatePrepared = true;
      return TEMPLATE_DB;
    }),
  );

const createFromTemplate = async (server: SharedServer, db: string, template: string) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await server.adminPool.query(`CREATE DATABASE "${db}" TEMPLATE "${template}"`);
      return;
    } catch (error) {
      const code = (error as { readonly code?: string } | null)?.code;
      if (code === "55006" && attempt < 10) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        continue;
      }
      throw error;
    }
  }
};

const sharedDatabase = (preMigrated: boolean) =>
  Effect.gen(function* () {
    const server = yield* ensureServer;
    const template = preMigrated ? yield* ensureTemplate(server) : undefined;
    const db = `db_${crypto.randomUUID().replaceAll("-", "")}`;
    yield* Effect.acquireRelease(
      Effect.promise(() =>
        template !== undefined
          ? createFromTemplate(server, db, template)
          : server.adminPool.query(`CREATE DATABASE "${db}"`).then(() => undefined),
      ),
      () =>
        Effect.promise(() =>
          server.adminPool.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(() => {}),
        ),
    );
    return {
      url: `postgres://postgres@127.0.0.1:${server.port}/${db}`,
      migrated: preMigrated,
      stops: Effect.die("shared worker postgres requires isolatedDatabase: true to stop"),
      starts: Effect.die("shared worker postgres requires isolatedDatabase: true to start"),
    } satisfies PostgresService;
  });

/** An empty database on the worker's shared PostgreSQL server. */
export const start = sharedDatabase(false);

/** A database cloned from a pre-migrated template on the worker's shared PostgreSQL server. */
export const migrated = sharedDatabase(true);

export class Postgres extends Context.Service<Postgres, PostgresService>()(
  "@aperture-browser/control/tests/Postgres",
) {}

/** One database for all the checks of a suite. */
export const layer = Layer.effect(Postgres, start);
