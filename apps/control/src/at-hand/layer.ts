import type { AtHand, Caller } from "@aperture-browser/control-api";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accountOf, reaches } from "../accounts/caller.ts";
import { Sessions } from "../sessions/service.ts";
import { SessionsStore } from "../sessions/store.ts";
import { AtHands } from "./service.ts";
import { AtHandStore, type Kept } from "./store.ts";

const same = (one: AtHand, other: AtHand) =>
  one.sessionId === other.sessionId && one.tab === other.tab;

/** What of it the caller reaches: a workspace they left keeps its sessions to itself. */
const shown = (caller: Caller, kept: ReadonlyArray<Kept>): ReadonlyArray<AtHand> =>
  kept
    .filter((one) => reaches(caller, one, { kind: "sessions", id: one.sessionId }))
    .map(({ sessionId, tab }) => ({ sessionId, tab }));

export const makeAtHands = Effect.fn("AtHands.make")(function* () {
  const store = yield* AtHandStore;
  const sessions = yield* Sessions;
  const sessionsStore = yield* SessionsStore;

  const list = Effect.fn("AtHands.list")(function* (caller: Caller) {
    const account = yield* accountOf(caller);
    return shown(caller, yield* store.of(account.id));
  });

  const keep = Effect.fn("AtHands.keep")(function* (
    caller: Caller,
    one: AtHand,
    kept: boolean,
    before: AtHand | null | undefined,
  ) {
    const account = yield* accountOf(caller);
    // What is let go may be of a session that is gone, or no longer the caller's.
    if (kept) {
      yield* sessions.get(caller, one.sessionId);
    }
    return yield* sessionsStore.alone(
      { workspaceId: null, accountId: account.id },
      Effect.gen(function* () {
        const all = yield* store.of(account.id);
        if (kept && before === undefined && all.some((other) => same(other, one))) {
          return shown(caller, all);
        }
        const others = all.filter((other) => !same(other, one));
        const found =
          before === undefined || before === null
            ? -1
            : others.findIndex((other) => same(other, before));
        yield* store.replace(
          account.id,
          kept
            ? others.toSpliced(found === -1 ? others.length : found, 0, {
                ...one,
                accountId: null,
                workspaceId: null,
              })
            : others,
        );
        return shown(caller, yield* store.of(account.id));
      }),
    );
  });

  return AtHands.of({ list, keep });
});

export const layer = Layer.effect(AtHands, makeAtHands());
