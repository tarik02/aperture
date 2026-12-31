import * as Executor from "@aperture-browser/e2e/src/executor.ts";
import { suite } from "@aperture-browser/e2e/src/suite.ts";
import { proto } from "@aperture-browser/executor-client";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { decodeJwt } from "jose";
import * as Control from "./src/control.ts";
import { Keepalives, registeredWith } from "./src/node.ts";

const needs = registeredWith({ APERTURE_FEATURES: "sound,cdp,mcp" }).pipe(
  Layer.provideMerge(Control.layer()),
);

suite(needs)("browser engines", (it) => {
  for (const engine of ["firefox", "webkit"] as const) {
    it.effect(`${engine} keeps MCP but offers neither sound nor raw CDP`, () =>
      Effect.gen(function* () {
        const { api } = yield* Control.account("Ada");
        const { client } = yield* Executor.Executor;
        const { id } = yield* api.sessions.create({ payload: { engine, suspended: true } });
        const placed = yield* client.sessions.get(id);
        expect(placed.engine).toBe(engine);
        expect(placed.features).toEqual([proto.Feature.MCP]);

        const { ticket } = yield* api.sessions.createTicket({
          params: { id },
          payload: { access: { sound: "r", mcp: "rw" } },
        });
        expect(decodeJwt(ticket).access).toEqual({ mcp: "rw" });
      }),
    );

    it.effect(`a ${engine} snapshot fixes the engine and rules out importing storage state`, () =>
      Effect.gen(function* () {
        const { api } = yield* Control.account("Bea");
        const { id } = yield* api.sessions.create({ payload: { engine, suspended: true } });
        const { id: snapshotId, engine: snapshotEngine } = yield* api.snapshots.take({
          params: { id },
          payload: {},
        });
        expect(snapshotEngine).toBe(engine);
        const fork = yield* api.sessions.create({ payload: { snapshotId, suspended: true } });
        expect(fork).toMatchObject({ engine, snapshotId });

        for (const source of [{ engine }, { snapshotId }]) {
          const refused = yield* Effect.flip(
            api.sessions.create({ payload: { ...source, storageState: {} } }),
          );
          expect(refused).toMatchObject({ _tag: "StorageStateUnsupported", engine });
        }

        const mismatch = { _tag: "SnapshotEngineMismatch", engine: "chromium", snapshotEngine };
        const wrong = yield* Effect.flip(
          api.sessions.create({ payload: { snapshotId, engine: "chromium", suspended: true } }),
        );
        expect(wrong).toMatchObject(mismatch);
        const chromium = yield* api.sessions.create({ payload: { suspended: true } });
        const replaced = yield* Effect.flip(
          api.snapshots.take({ params: { id: chromium.id }, payload: { replaces: snapshotId } }),
        );
        expect(replaced).toMatchObject(mismatch);
      }),
    );
  }

  it.effect("a node that advertised no engine list gets only Chromium sessions", () =>
    Effect.gen(function* () {
      const { sql } = yield* Control.Control;
      const keepalives = yield* Keepalives;
      yield* keepalives.stop;
      const { api } = yield* Control.account("Cy");
      yield* sql`UPDATE live_nodes SET offers = offers - 'engines'`;
      const refused = yield* Effect.flip(
        api.sessions.create({ payload: { engine: "firefox", suspended: true } }),
      );
      expect(refused._tag).toBe("NoNode");
      const session = yield* api.sessions.create({ payload: { suspended: true } });
      expect(session.engine).toBe("chromium");
      const { client } = yield* Executor.Executor;
      expect((yield* client.sessions.get(session.id)).features).toContain(proto.Feature.CDP);
    }),
  );
});
