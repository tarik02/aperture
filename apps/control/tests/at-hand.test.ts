import type { AtHand } from "@aperture-browser/control-api";
import { suite } from "@aperture-browser/e2e/src/suite.ts";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Control from "./src/control.ts";
import { registered } from "./src/node.ts";

type Account = Effect.Success<ReturnType<typeof Control.account>>;

const whole = (sessionId: string): AtHand => ({ sessionId, tab: null });

/** A session nothing runs of: what is kept at hand is of its record alone. */
const resting = (account: Account, label: string, workspaceId?: string) =>
  account.api.sessions
    .create({ payload: { suspended: true, label, workspaceId } })
    .pipe(Effect.map((session) => session.id));

suite(registered.pipe(Layer.provideMerge(Control.layer())))("what is kept at hand", (it) => {
  it.effect("sessions and their tabs are kept in the order they are put in", () =>
    Effect.gen(function* () {
      const ada = yield* Control.account("Ada");
      const one = whole(yield* resting(ada, "One"));
      const other = whole(yield* resting(ada, "Other"));
      const tab = { ...other, tab: 1 };
      const { keep, list } = ada.api.atHand;
      expect(yield* list()).toEqual([]);

      yield* keep({ payload: { ...one, kept: true } });
      expect(yield* keep({ payload: { ...tab, kept: true } })).toEqual([one, tab]);
      // A session and a tab of it are two things.
      expect(yield* keep({ payload: { ...other, kept: true, before: tab } })).toEqual([
        one,
        other,
        tab,
      ]);
      // Kept already, it stays where it is, unless a place is asked for.
      expect(yield* keep({ payload: { ...one, kept: true } })).toEqual([one, other, tab]);
      expect(yield* keep({ payload: { ...one, kept: true, before: null } })).toEqual([
        other,
        tab,
        one,
      ]);
      expect(yield* keep({ payload: { ...other, kept: false } })).toEqual([tab, one]);
      expect(yield* list()).toEqual([tab, one]);

      yield* ada.api.sessions.delete({ params: { id: other.sessionId } });
      expect(yield* list()).toEqual([one]);
    }),
  );

  it.effect("it is for the account alone, of what it reaches, and changed by who may write", () =>
    Effect.gen(function* () {
      const control = yield* Control.Control;
      const ada = yield* Control.account("Ada");
      const eve = yield* Control.account("Eve");
      const one = whole(yield* resting(ada, "One"));
      yield* ada.api.atHand.keep({ payload: { ...one, kept: true } });
      expect(yield* eve.api.atHand.list()).toEqual([]);
      const notTheirs = yield* Effect.flip(
        eve.api.atHand.keep({ payload: { ...one, kept: true } }),
      );
      expect(notTheirs._tag).toBe("SessionNotFound");

      const reads = yield* ada.api.accounts.createOwnToken({
        payload: { name: "reads", scopes: ["sessions:read"] },
      });
      const reader = yield* control.as(reads.token);
      expect(yield* reader.atHand.list()).toEqual([one]);
      const readsOnly = yield* Effect.flip(
        reader.atHand.keep({ payload: { ...one, kept: false } }),
      );
      expect(readsOnly._tag).toBe("Forbidden");
    }),
  );

  it.effect("what is of a workspace that was left is hidden, and in its place on coming back", () =>
    Effect.gen(function* () {
      const ada = yield* Control.account("Ada");
      const bob = yield* Control.account("Bob");
      const team = yield* ada.api.workspaces.create({ payload: { name: "Kept team" } });
      const member = { params: { id: team.id, accountId: bob.account.id } };
      yield* ada.api.workspaces.admit({ ...member, payload: { role: "member" } });
      const shared = whole(yield* resting(ada, "Shared", team.id));
      const own = whole(yield* resting(bob, "Own"));
      const { keep, list } = bob.api.atHand;
      yield* keep({ payload: { ...shared, kept: true } });
      yield* keep({ payload: { ...own, kept: true } });

      yield* ada.api.workspaces.dismiss(member);
      expect(yield* list()).toEqual([own]);
      // What is changed meanwhile takes away nothing that is not seen.
      const tab = { ...own, tab: 2 };
      expect(yield* keep({ payload: { ...tab, kept: true } })).toEqual([own, tab]);

      yield* ada.api.workspaces.admit({ ...member, payload: { role: "member" } });
      expect(yield* list()).toEqual([shared, own, tab]);
    }),
  );
});
