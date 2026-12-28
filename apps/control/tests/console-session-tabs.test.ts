import * as Mcp from "@aperture-browser/e2e/src/mcp.ts";
import { suite } from "@aperture-browser/e2e/src/suite.ts";
import * as Viewer from "@aperture-browser/e2e/src/viewer.ts";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Control from "./src/control.ts";
import * as Proxy from "./src/proxy.ts";
import {
  BUTTONS,
  DARK,
  needs,
  placed,
  rested,
  shot,
  signInWithToken,
  withSession,
} from "./src/console.ts";

/** A page told from the others by its colour and its title. */
const page = (title: string, colour: string) =>
  `data:text/html,<title>${title}</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:%23${colour};color:white;font:bold 64px sans-serif">${title}</body>`;

suite(needs)("a session's tabs in the console's grid", (it) => {
  it.effect("a card stands for each of its session's tabs, and the grid shows them all", () =>
    Effect.gen(function* () {
      const { account: ada, path } = yield* withSession("Ada");
      const proxy = yield* Proxy.Proxy;
      const viewer = yield* Viewer.Viewer;
      const fs = yield* FileSystem.FileSystem;
      const id = path.split("/").at(-1) ?? "";
      yield* ada.api.sessions.describe({
        params: { id },
        payload: { label: "Checkout flow", tags: {} },
      });

      // The agent opens a tab of its own beside the one the session starts with: four in all.
      const agent = yield* Mcp.connect(`${proxy.url}${path}`, ada.token);
      yield* agent.call("navigate", { url: page("Cart", "2563eb") });
      yield* agent.call("tabs", { action: "new", url: page("Payment", "16a34a") });
      yield* agent.call("tabs", { action: "new", url: page("Receipt", "c026d3") });

      const view = yield* viewer.open(`${proxy.url}/`);
      yield* signInWithToken(view, ada.token);
      const card = `[data-console-session="${id}"]`;
      yield* view.until(
        `!!document.querySelector('${card} [data-console-session-tabs]')`,
        "30 seconds",
      );
      yield* view.until(
        `document.querySelector(${JSON.stringify(`${card} img`)})?.naturalWidth > 0`,
        "30 seconds",
      );
      expect(yield* view.text(`${card} [data-console-session-tabs]`)).toContain("4");
      yield* shot(view, fs, "console-session-tabs-card");

      yield* view.hover(`${card} [data-console-session-open]`);
      yield* view.until(`!!document.querySelector("[data-console-session-strip]")`, "10 seconds");
      yield* view.until(
        `[...document.querySelectorAll("[data-console-session-strip] img")].every((one) => one.naturalWidth > 0)`,
        "30 seconds",
      );
      yield* shot(view, fs, "console-session-tabs-strip");

      yield* view.click(`[data-console-sessions-view="tabs"]`);
      yield* view.until(
        `document.querySelectorAll("[data-console-tab-card]").length >= 4`,
        "30 seconds",
      );
      yield* view.until(
        `[...document.querySelectorAll("[data-console-tab-card] img")].every((one) => one.naturalWidth > 0)`,
        "30 seconds",
      );
      yield* shot(view, fs, "console-session-tabs-view");
      yield* view.click(`[aria-label="Search tabs"]`);
      yield* view.type("pay");
      yield* view.until(
        `document.querySelectorAll("[data-console-tab-card]").length === 1`,
        "10 seconds",
      );
      yield* shot(view, fs, "console-session-tabs-search");

      yield* ada.api.sessions.suspend({ params: { id } });
      yield* view.goto("/-/sessions");
      // The browser keeps the view that was chosen last.
      yield* view.until(`!!document.querySelector("[data-console-tabs]")`);
      yield* view.click(`[data-console-sessions-view="sessions"]`);
      yield* view.until(
        `!!document.querySelector('${card} [data-console-session-tabs]') && document.querySelector(${JSON.stringify(`${card} img`)})?.naturalWidth > 0`,
        "60 seconds",
      );
      yield* shot(view, fs, "console-session-tabs-suspended");
      yield* view.hover(`${card} [data-console-session-open]`);
      yield* view.until(
        `[...document.querySelectorAll("[data-console-session-strip] img")].length >= 4 && [...document.querySelectorAll("[data-console-session-strip] img")].every((one) => one.naturalWidth > 0)`,
        "30 seconds",
      );
      yield* shot(view, fs, "console-session-tabs-suspended-strip");

      yield* view.click(`[data-console-sessions-view="tabs"]`);
      yield* view.reload;
      yield* view.until(`!!document.querySelector("[data-console-tab-card]")`, "30 seconds");
      yield* view.evaluate(DARK);
      yield* view.until(
        `[...document.querySelectorAll("[data-console-tab-card] img")].length >= 4 && [...document.querySelectorAll("[data-console-tab-card] img")].every((one) => one.naturalWidth > 0)`,
        "30 seconds",
      );
      yield* shot(view, fs, "console-session-tabs-view-dark");
      yield* view.close;
    }),
  );

  it.effect("whoever signs in next in the same page is in a session as themselves", () =>
    Effect.gen(function* () {
      const proxy = yield* Proxy.Proxy;
      const viewer = yield* Viewer.Viewer;
      const eve = yield* Control.account("Eve");
      const finn = yield* Control.account("Finn");
      const team = yield* eve.api.workspaces.create({ payload: { name: "Eve and Finn" } });
      yield* eve.api.workspaces.admit({
        params: { id: team.id, accountId: finn.account.id },
        payload: { role: "member" },
      });
      const { id } = yield* eve.api.sessions.create({ payload: { workspaceId: team.id } });
      const isIn = (name: string) =>
        `!!document.querySelector('[data-session-presence] [aria-label^="${name} (you)"]')`;

      const page = yield* viewer.open(`${proxy.url}/-/sessions/${id}`);
      yield* page.evaluate("(localStorage.clear(), true)");
      yield* page.reload;
      yield* signInWithToken(page, eve.token);
      yield* page.until(isIn("Eve"), "60 seconds");

      // Signed out in another tab, this one is not loaded anew.
      const other = yield* viewer.open(`${proxy.url}/-/workspaces`);
      yield* other.until(`!!document.querySelector("[data-console-sign-out]")`);
      yield* rested(other);
      yield* other.click("[data-console-sign-out]");
      yield* other.until(`!!document.querySelector('${BUTTONS} button:last-child')`);
      yield* placed(other);
      yield* other.click(`${BUTTONS} button:last-child`);
      yield* signInWithToken(page, finn.token);
      yield* page.until(
        `!!document.querySelector("[data-session-presence] [aria-label*='(you)']")`,
      );
      expect(yield* page.evaluate(isIn("Finn"))).toBe(true);
      yield* other.close;
    }),
  );
});
