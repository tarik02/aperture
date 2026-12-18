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
};

export const makeSearch = Effect.fn("Search.make")(function* () {
  const store = yield* SearchStore;

  const find = Effect.fn("Search.find")(function* (caller: Caller, q: string, limit: number) {
    // An admin finds what anyone else would: what is theirs as a member, and no account.
    const found = yield* store.find({
      q,
      limit,
      reach: reachOf(caller),
      sessions: covers(caller.scopes, "sessions:read"),
      snapshots: covers(caller.scopes, "snapshots:read"),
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
