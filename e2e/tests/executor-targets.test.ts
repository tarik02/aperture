import * as UrlPath from "@aperture-browser/shared/url-path";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Executor } from "../src/executor.ts";
import * as Node from "../src/node.ts";
import type { Target } from "../src/runner.ts";
import { suite } from "../src/suite.ts";
import { happens, until } from "../src/wait.ts";

const node = Node.layer({ features: ["cdp"] });

const PNG_SIGNATURE = "PNG";
/** Where a PNG says how many pixels wide and high it is. */
const PNG_WIDTH_AT = 16;
const PNG_HEIGHT_AT = 20;

const isPng = (picture: Uint8Array) =>
  new TextDecoder().decode(picture.subarray(1, 4)) === PNG_SIGNATURE;

const same = (one: Uint8Array, other: Uint8Array) =>
  one.length === other.length && one.every((byte, at) => byte === other[at]);

/** The number a PNG has at a place, which it writes highest byte first. */
const numberAt = (picture: Uint8Array, at: number) =>
  new DataView(picture.buffer, picture.byteOffset, picture.byteLength).getUint32(at);

interface Viewport {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

const hasViewport = (target: Target | undefined, viewport: Viewport) =>
  target !== undefined &&
  target.width === viewport.width &&
  target.height === viewport.height &&
  target.scale === viewport.scale;

suite(node)("the targets of a session on a node", (it) => {
  let session: string;
  let opened: Node.Opened;
  let firstTab: Target;
  let openedPicture: Uint8Array;

  const screenshot = (target: string) =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      return yield* Node.bytes(executor, session, UrlPath.make`/targets/${target}/screenshot.png`);
    });

  /** Asks for a viewport and waits until the opened target has `becomes`. */
  const resize = (asked: Viewport, becomes: Viewport = asked) =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      yield* executor.session(session, "PUT", UrlPath.make`/targets/${opened.id}/viewport`, asked);
      return yield* Node.targetsOnce(
        executor,
        session,
        `the target being ${becomes.width}x${becomes.height} at ${becomes.scale}`,
        (all) =>
          hasViewport(
            all.find((target) => target.id === opened.id),
            becomes,
          ),
      );
    });

  it.effect("a session's pages are its targets: the first tab and one opened since", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      session = (yield* executor.client.sessions.create()).id;
      opened = yield* Node.open(executor, session, Node.TRIAL_PAGE);

      const all = yield* Node.targets(executor, session);
      expect(all).toHaveLength(2);
      expect(all.at(-1)?.id).toBe(opened.id);
      firstTab = all[0]!;
    }),
  );

  it.effect("a new target is at the viewport size", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      const all = yield* Node.targets(executor, session);
      expect(all.at(-1)).toMatchObject({ width: 1280, height: 720 });
    }),
  );

  it.effect("a target's screenshot is a PNG", () =>
    Effect.gen(function* () {
      openedPicture = yield* screenshot(opened.id);
      expect(isPng(openedPicture)).toBe(true);
    }),
  );

  // A page that has loaded has not drawn yet, and a window nothing was drawn in is as
  // blank as another: the two are told apart once the opened page shows in its own. The
  // browser opens a page in the window of the tab it is opened from, and shows it there
  // for a moment before the page is moved to a window of its own: the first tab's window
  // has its picture until the first tab is drawn again. Each look takes both pictures.
  it.effect("each target has a window of its own", () =>
    Effect.gen(function* () {
      expect(isPng(yield* screenshot(firstTab.id))).toBe(true);
      const apart = yield* happens(
        Effect.all([screenshot(firstTab.id), screenshot(opened.id)]).pipe(
          Effect.map(([first, other]) => !same(first, other)),
        ),
        "30 seconds",
      );
      expect(apart).toBe(true);
    }),
  );

  // A target has a viewport of its own: its page's size and how many pixels it draws to one.
  it.effect("a target takes a viewport and scale of its own", () =>
    Effect.gen(function* () {
      const all = yield* resize({ width: 800, height: 600, scale: 2 });
      expect(all.at(-1)).toMatchObject({ width: 800, height: 600, scale: 2 });
      expect(all[0]).toMatchObject({ width: 1280, height: 720, scale: 1 });
    }),
  );

  it.effect("its page has the size and the pixel ratio", () =>
    Effect.gen(function* () {
      const seen = yield* opened.page.evaluate(
        "[innerWidth, innerHeight, devicePixelRatio].join()",
      );
      expect(seen).toBe("800,600,2");
    }),
  );

  it.effect("its picture has the pixels", () =>
    Effect.gen(function* () {
      const picture = yield* screenshot(opened.id);
      expect(numberAt(picture, PNG_WIDTH_AT)).toBe(1600);
      expect(numberAt(picture, PNG_HEIGHT_AT)).toBe(1200);
    }),
  );

  it.effect("a viewport is bounded to what can be drawn", () =>
    Effect.gen(function* () {
      const all = yield* resize(
        { width: 9000, height: 100, scale: 9 },
        { width: 4096, height: 100, scale: 1 },
      );
      expect(all.at(-1)).toMatchObject({ width: 4096, height: 100, scale: 1 });
    }),
  );

  it.effect("and goes back to what it was", () =>
    Effect.gen(function* () {
      const all = yield* resize({ width: 1280, height: 720, scale: 1 });
      expect(all.at(-1)).toMatchObject({ width: 1280, height: 720, scale: 1 });
    }),
  );

  it.effect("a page that a page opens is a target", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      yield* opened.page.evaluate("window.open('about:blank') && 1");

      const all = yield* Node.targetsOnce(
        executor,
        session,
        "the popup being a target",
        (all) => all.length === 3,
      );
      const popups = all.filter((target) => ![firstTab.id, opened.id].includes(target.id));
      expect(popups).toHaveLength(1);
    }),
  );

  it.effect("a closed page is no target", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      const before = yield* Node.targets(executor, session);
      const popup = before.find((target) => ![firstTab.id, opened.id].includes(target.id));
      yield* opened.cdp.call("Target.closeTarget", { targetId: popup?.id });

      const all = yield* Node.targetsOnce(
        executor,
        session,
        "the popup being no target",
        (all) => all.length === 2,
      );
      expect(all.map((target) => target.id)).toEqual([firstTab.id, opened.id]);
    }),
  );

  it.effect("a tab is opened after another over HTTP, and listed no more once it is closed", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      const made = yield* executor.session(session, "POST", "/targets", { after: firstTab.tab });
      expect(made.status).toBe(201);
      const all = yield* Node.targetsOnce(
        executor,
        session,
        "the new tab being a target",
        (all) => all.length === 3,
      );
      expect([all[0]?.id, all[2]?.id]).toEqual([firstTab.id, opened.id]);

      const closed = yield* executor.session(
        session,
        "DELETE",
        UrlPath.make`/targets/${all[1]?.tab ?? ""}`,
      );
      expect(closed.status).toBe(204);
      // Asked once, and at once.
      expect((yield* Node.targets(executor, session)).map((target) => target.id)).toEqual([
        firstTab.id,
        opened.id,
      ]);
    }),
  );

  it.effect("a tab is moved before another over HTTP, and to the end", () =>
    Effect.gen(function* () {
      const executor = yield* Executor;
      const move = (before: number | null) =>
        executor
          .session(session, "PUT", UrlPath.make`/targets/${opened.id}/place`, { before })
          .pipe(Effect.map((answer) => answer.status));
      const order = Node.targets(executor, session).pipe(
        Effect.map((all) => all.map((target) => target.id)),
      );

      expect(yield* move(firstTab.tab)).toBe(204);
      expect(yield* order).toEqual([opened.id, firstTab.id]);
      // Before one that is closed: it stays.
      expect(yield* move(999)).toBe(404);
      expect(yield* order).toEqual([opened.id, firstTab.id]);
      expect(yield* move(null)).toBe(204);
      expect(yield* order).toEqual([firstTab.id, opened.id]);
    }),
  );

  it.effect(
    "how a tab's pages are shown stays the tab's when the session is suspended and resumed",
    () =>
      Effect.gen(function* () {
        const executor = yield* Executor;
        const mode = yield* executor.session(
          session,
          "PUT",
          UrlPath.make`/targets/${opened.id}/mode`,
          { mode: "mobile" },
        );
        expect(mode.status).toBe(204);
        const before = (yield* Node.targetsOnce(
          executor,
          session,
          "the tab being shown as on a phone",
          (all) => all.some((target) => target.id === opened.id && target.mobile),
        )).find((target) => target.id === opened.id);

        const SAYS = `JSON.stringify({ agent: /Mobile/u.test(navigator.userAgent), touches: navigator.maxTouchPoints > 0, coarse: matchMedia("(pointer: coarse)").matches, width: innerWidth })`;
        // The page there loads again as a phone's a moment after the tab is told to be one.
        const phone = yield* until(
          "the tab's page being a phone's",
          opened.page
            .evaluate(SAYS, Schema.String)
            .pipe(
              Effect.map(
                (said) => said.startsWith(`{"agent":true,"touches":true,"coarse":true`) && said,
              ),
            ),
        );

        yield* executor.client.sessions.suspend(session);
        yield* executor.client.sessions.resume(session);

        // The tab is another target after the session ran anew, and the same tab.
        const all = yield* Node.targetsOnce(
          executor,
          session,
          "the tab being there again, shown as on a phone",
          (all) => all.some((target) => target.tab === before?.tab && target.mobile),
        );
        const after = all.find((target) => target.tab === before?.tab);
        expect(after).toMatchObject({ mode: "mobile", mobile: true, width: before?.width });
        expect(after?.id).not.toBe(opened.id);
        // The tab that was left to its holder is left to its holder.
        expect(all.find((target) => target.tab === firstTab.tab)).toMatchObject({
          mode: "auto",
          mobile: false,
        });

        // Its page is asked for and laid out as a phone's again, not only told to be one.
        const cdp = yield* executor.cdp(session);
        const page = yield* cdp.attach(after?.id ?? "");
        const shown = page.evaluate(SAYS, Schema.String);
        yield* until(
          "the resumed tab's page being a phone's",
          shown.pipe(Effect.map((said) => said === phone)),
          "10 seconds",
        ).pipe(Effect.ignore);
        expect(yield* shown).toBe(phone);
      }).pipe(Effect.scoped),
  );
});
