import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Mcp from "../src/mcp.ts";
import * as Runner from "../src/runner.ts";
import * as Site from "../src/site.ts";
import { suite } from "../src/suite.ts";
import { type Page, ready, snapshot, Viewer } from "../src/viewer.ts";
import * as ViewerLive from "../src/viewer.ts";
import { happens } from "../src/wait.ts";
import {
  clickItem,
  clickPicture,
  closeMenus,
  closeTab,
  comes,
  dataPage,
  escape,
  EVERY_FEATURE,
  inTab,
  keepErrors,
  loggedErrors,
  menuItem,
  openByAutomation,
  openMenu,
  pictureAt,
  pictureKeepsUp,
  selectTab,
} from "../src/workbench.ts";

const session = Layer.mergeAll(
  Runner.layer({
    features: EVERY_FEATURE,
    args: ["--egress-allow", "127.0.0.1", "--egress-allow", "::1"],
  }),
  ViewerLive.layer,
);

const LINKED = "https://example.com/?from=link";

const LINKING = dataPage(`
  <title>Menus check</title>
  <body style="margin:0">
    <a href="${LINKED}" style="position:absolute;left:100px;top:200px;font-size:30px">a link to follow</a>
    <p id="words" style="position:absolute;left:100px;top:260px;font-size:30px;margin:0">some text</p>
  </body>
`);

/** A point on the page's link, in the tab's logical pixels. */
const LINK = { x: 180, y: 215 };

/** The ends of the text there is to select, and a point in its middle. */
const WORDS = { from: { x: 102, y: 275 }, to: { x: 212, y: 275 }, middle: { x: 160, y: 275 } };

const PAGE_MENU = "[data-session-page-menu]";

/** What is selected in the tab. */
const selected = (mcp: Mcp.Mcp, tab: number) => inTab(mcp, tab, "String(getSelection())");

/** Drags the left button across the picture from one point of the tab to another, as a hand does. */
const dragPicture = (
  page: Page,
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
) =>
  Effect.gen(function* () {
    const start = yield* pictureAt(page, from.x, from.y);
    const end = yield* pictureAt(page, to.x, to.y);
    yield* page.mouse("mouseMoved", start.x, start.y);
    yield* page.mouse("mousePressed", start.x, start.y, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    for (let step = 1; step <= 10; step++) {
      const x = start.x + ((end.x - start.x) * step) / 10;
      const y = start.y + ((end.y - start.y) * step) / 10;
      yield* page.mouse("mouseMoved", x, y, { button: "left", buttons: 1 });
    }
    yield* page.mouse("mouseReleased", end.x, end.y, { button: "left", buttons: 0, clickCount: 1 });
  });

/** Double-clicks the left button on the picture at a point of the tab. */
const doubleClickPicture = (page: Page, x: number, y: number) =>
  Effect.gen(function* () {
    // A tab just opened is shown at another shape for a moment: the presses, at one point of
    // the window, would come to points of the tab apart, and be two clicks, not a double one.
    yield* pictureKeepsUp(page);
    const at = yield* pictureAt(page, x, y);
    yield* page.mouse("mouseMoved", at.x, at.y);
    for (const clickCount of [1, 2]) {
      yield* page.mouse("mousePressed", at.x, at.y, { button: "left", buttons: 1, clickCount });
      yield* page.mouse("mouseReleased", at.x, at.y, { button: "left", buttons: 0, clickCount });
    }
  });

/** Right-clicks text that is selected, and tells what the menu came with, if it came. */
const rightClickSelected = (page: Page, mcp: Mcp.Mcp, tab: number) =>
  Effect.gen(function* () {
    yield* clickPicture(page, WORDS.middle.x, WORDS.middle.y, "right");
    const came = yield* comes(page, "s.menu !== undefined");
    return {
      came,
      text: came ? yield* snapshot(page, "s.menu.text ?? null") : null,
      selectedAfter: yield* selected(mcp, tab),
    };
  });

/** The page menu's edges, and the window's. */
const menuWithinWindow = (page: Page) =>
  page.evaluate(
    `(() => {
      const menu = document.querySelector("${PAGE_MENU}").getBoundingClientRect();
      return menu.left >= 0 && menu.top >= 0 && menu.right <= innerWidth && menu.bottom <= innerHeight;
    })()`,
  );

/** Has this browser refuse what a page writes to its clipboard without a click. */
const refuseClipboard = (page: Page) =>
  page.evaluate(
    `(() => {
      const refuse = () => Promise.reject(new DOMException("refused", "NotAllowedError"));
      navigator.clipboard.write = refuse;
      navigator.clipboard.writeText = refuse;
    })()`,
  );

suite(session)("the workbench's menus and the clipboard", (it) => {
  let page: Page;
  let mcp: Mcp.Mcp;
  let linking: number;

  it.effect("a right click on a link shows the page menu where the click was", () =>
    Effect.gen(function* () {
      const runner = yield* Runner.Runner;
      const viewer = yield* Viewer;
      mcp = yield* Mcp.connect(runner.url, runner.token);
      page = yield* viewer.open(runner.page(), { scheme: "light" });
      yield* ready(page);
      yield* keepErrors(page);
      linking = yield* openByAutomation(mcp, LINKING);
      yield* page.until(`!!document.querySelector('[data-browser-tab][data-tab="${linking}"]')`);
      expect(yield* selectTab(page, linking)).toBe(true);
      yield* page.until("document.querySelector('[data-aperture-surface=video]').videoWidth > 0");

      const clicked = yield* clickPicture(page, LINK.x, LINK.y, "right");
      expect(yield* comes(page, "s.menu !== undefined && s.menu.link !== undefined")).toBe(true);
      // Where it is once it has come to rest: it grows into its place.
      const menu = yield* page.rests(`document.querySelector(${JSON.stringify(PAGE_MENU)})`);
      expect(Math.abs(menu.left - clicked.x)).toBeLessThan(6);
      expect(Math.abs(menu.top - clicked.y)).toBeLessThan(6);
    }),
  );

  it.effect("'Open link in new tab' opens the link in a tab, and the menu goes", () =>
    Effect.gen(function* () {
      const before = yield* snapshot(page, "s.targets.length", Schema.Number);
      yield* clickItem(page, "Open link in new tab");
      const opened = yield* comes(
        page,
        `s.targets.length === ${before + 1} && s.targets.some((target) => target.url.startsWith("${LINKED}"))`,
        "20 seconds",
      );
      expect(opened).toBe(true);
      expect(yield* comes(page, "s.menu === undefined")).toBe(true);

      const followed = yield* snapshot(
        page,
        `s.targets.find((target) => target.url.startsWith("${LINKED}")).tab`,
        Schema.Number,
      );
      expect(yield* closeTab(page, followed)).toBe(true);
    }),
  );

  it.effect("the page menu stays within the window near its edge, and Escape dismisses it", () =>
    Effect.gen(function* () {
      expect(yield* selectTab(page, linking)).toBe(true);
      const corner = yield* snapshot(
        page,
        "({ x: watched.width - 10, y: watched.height - 5 })",
        Schema.Struct({ x: Schema.Number, y: Schema.Number }),
      );
      yield* clickPicture(page, corner.x, corner.y, "right");
      yield* page.rests(`document.querySelector(${JSON.stringify(PAGE_MENU)})`);
      expect(yield* menuWithinWindow(page)).toBe(true);

      yield* escape(page);
      expect(yield* comes(page, "s.menu === undefined")).toBe(true);
    }),
  );

  it.effect("'Copy link address' copies the link to this browser's clipboard", () =>
    Effect.gen(function* () {
      yield* clickPicture(page, LINK.x, LINK.y, "right");
      yield* clickItem(page, "Copy link address");
      const copied = yield* happens(
        page.evaluate("navigator.clipboard.readText()").pipe(Effect.map((text) => text === LINKED)),
      );
      expect(copied).toBe(true);
    }),
  );

  it.effect("a right click on text selected by a drag shows the page menu with Copy", () =>
    Effect.gen(function* () {
      yield* clickPicture(page, 40, 40);
      yield* dragPicture(page, WORDS.from, WORDS.to);
      const selectedAll = selected(mcp, linking).pipe(Effect.map((text) => text === "some text"));
      expect(yield* happens(selectedAll)).toBe(true);

      // A hand holds the button a while: the menu comes before it is let go.
      const at = yield* pictureAt(page, WORDS.middle.x, WORDS.middle.y);
      yield* page.mouse("mouseMoved", at.x, at.y);
      yield* page.mouse("mousePressed", at.x, at.y, { button: "right", buttons: 2, clickCount: 1 });
      expect(yield* comes(page, "s.menu !== undefined")).toBe(true);
      yield* page.rests(menuItem("Copy"));
      yield* page.mouse("mouseReleased", at.x, at.y, {
        button: "right",
        buttons: 0,
        clickCount: 1,
      });
      expect(yield* snapshot(page, "s.menu?.text ?? null")).toBe("some text");
      expect(yield* selected(mcp, linking)).toBe("some text");
      yield* page.rests(menuItem("Copy"));
      yield* escape(page);
      expect(yield* comes(page, "s.menu === undefined")).toBe(true);
    }),
  );

  it.effect(
    "a right click on a word selected by a double click shows the page menu with Copy",
    () =>
      Effect.gen(function* () {
        yield* clickPicture(page, 40, 40);
        yield* doubleClickPicture(page, WORDS.middle.x - 20, WORDS.middle.y);
        expect(
          yield* happens(
            selected(mcp, linking).pipe(Effect.map((text) => String(text).trim() === "some")),
          ),
        ).toBe(true);

        const shown = yield* rightClickSelected(page, mcp, linking);
        expect({
          ...shown,
          text: String(shown.text).trim(),
          selectedAfter: String(shown.selectedAfter).trim(),
        }).toEqual({
          came: true,
          text: "some",
          selectedAfter: "some",
        });
        yield* page.rests(menuItem("Copy"));
        yield* escape(page);
        expect(yield* comes(page, "s.menu === undefined")).toBe(true);
      }),
  );

  it.effect("a right click in a frame of another site shows the page menu with Copy", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let port = 0;
        const site = yield* Site.serve(
          Site.by((request) =>
            request.url === "/framed"
              ? Site.html(
                  `<body style="margin:0"><p style="margin:0;font-size:30px">framed words</p></body>`,
                )
              : Site.html(
                  `<title>framing</title><body style="margin:0"><iframe src="http://localhost:${port}/framed" onload="document.title = 'framed'" style="position:absolute;left:100px;top:400px;width:400px;height:100px;border:0"></iframe></body>`,
                ),
          ),
        );
        port = site.port;
        const framing = yield* openByAutomation(mcp, `${site.url}/`);
        expect(yield* selectTab(page, framing)).toBe(true);
        const framed = `s.targets.some((target) => target.tab === ${framing} && target.title === "framed")`;
        expect(yield* comes(page, framed, "20 seconds")).toBe(true);

        // "framed", a word of the frame's, in the tab.
        yield* doubleClickPicture(page, 140, 417);
        yield* clickPicture(page, 140, 417, "right");
        expect(yield* comes(page, "s.menu !== undefined")).toBe(true);
        expect(String(yield* snapshot(page, "s.menu.text ?? null")).trim()).toBe("framed");
        yield* page.rests(menuItem("Copy"));
        yield* escape(page);
        expect(yield* comes(page, "s.menu === undefined")).toBe(true);
        expect(yield* closeTab(page, framing)).toBe(true);
        expect(yield* selectTab(page, linking)).toBe(true);
      }),
    ),
  );

  it.effect("the browser menu offers to copy from the session", () =>
    Effect.gen(function* () {
      yield* openMenu(page, "[data-workbench-menu]", "Copy from the session");
      expect(yield* page.evaluate(`!!(${menuItem("Copy from the session")})`)).toBe(true);
      yield* closeMenus(page);
    }),
  );

  it.effect("a copy this browser's clipboard refuses is offered as a notice", () =>
    Effect.gen(function* () {
      yield* refuseClipboard(page);
      yield* inTab(
        mcp,
        linking,
        "(getSelection().selectAllChildren(document.getElementById('words')), true)",
      );
      yield* page.evaluate("apertureSession.copySelection()");
      const noticed = yield* happens(
        page
          .text("[data-sonner-toast]")
          .pipe(Effect.map((text) => text?.includes("The session copied something") === true)),
      );
      expect(noticed).toBe(true);
    }),
  );

  it.effect("the page threw nothing and logged no error", () =>
    Effect.gen(function* () {
      expect(page.errors()).toEqual([]);
      expect(yield* loggedErrors(page)).toEqual([]);
    }),
  );
});
