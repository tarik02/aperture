import { type Caller, covers } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { reachOf } from "../store/reach.ts";
import { Search } from "./service.ts";
import { type Found, SearchStore } from "./store.ts";

const UNNAMED: Record<Found["kind"], string> = {
  session: "Unnamed session",
  snapshot: "Unnamed snapshot",
  workspace: "Unnamed workspace",
  person: "Unnamed person",
  service: "Unnamed service account",
};

/**
 * The workspaces a caller is told of, as `Workspaces.list` tells them: an admin all of
 * them, anyone else theirs, and a token held to resources those it names alone.
 */
const workspacesOf = (caller: Caller) => {
  const { resources } = caller;
  if (caller.admin) {
    return { ids: resources === null ? null : resources.workspaces };
  }
  const theirs = caller.workspaces.map((workspace) => workspace.id);
  return {
    ids: resources === null ? theirs : theirs.filter((id) => resources.workspaces.includes(id)),
  };
};

export const makeSearch = Effect.fn("Search.make")(function* () {
  const store = yield* SearchStore;

  const find = Effect.fn("Search.find")(function* (caller: Caller, q: string, limit: number) {
    const reach = reachOf(caller);
    const found = yield* store.find({
      q,
      limit,
      sessions: covers(caller.scopes, "sessions:read") ? reach : null,
      snapshots: covers(caller.scopes, "snapshots:read") ? reach : null,
      workspaces: workspacesOf(caller),
      accounts: caller.admin,
    });
    // What was found by its id and by its name is told once, as found by its id.
    const seen = new Set<string>();
    return found
      .toSorted((a, b) => Number(b.byId) - Number(a.byId) || b.score - a.score)
      .filter((one) => {
        const key = `${one.kind}:${one.id}`;
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      })
      .slice(0, limit)
      .map((one) => ({
        kind: one.kind,
        id: one.id,
        title: one.name ?? UNNAMED[one.kind],
        detail: one.detail,
        workspaceId: one.workspaceId,
        score: one.score,
      }));
  });

  return Search.of({ find });
});

export const layer = Layer.effect(Search, makeSearch());
