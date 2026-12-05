import type { PictureWay, Session } from "@aperture-browser/session-client";
import { runWorkbench } from "@aperture-browser/session-ui";
import { readWorkbenchTheme } from "@aperture-browser/session-ui/appearance";
import { Effect, Stream } from "effect";
import "./styles.css";

declare global {
  interface Window {
    /** The session's client, for automation and tests. None while there is no connection. */
    apertureSession: Session | undefined;
  }
}

const isWay = (value: string | null): value is PictureWay =>
  value === "video" || value === "frames" || value === "tiles";

// The page is served by its session, at the session's own base: `/` by a session that runs
// on its own, `/sessions/<id>` by an executor.
const base = `${location.origin}${location.pathname.replace(/\/+$/u, "")}`;
const query = new URLSearchParams(location.search);
const token = query.get("token") ?? undefined;
const name = query.get("name") ?? undefined;
const asked = query.get("pixels");
const pixels = isWay(asked) ? asked : undefined;
// `tab=N` is the tab watched first, in place of the one the session watched last.
const tab = Number.parseInt(query.get("tab") ?? "", 10);
// `fit=0` leaves targets the size they have, for whoever watches without changing them.
const fit = !["0", "off", "false"].includes(query.get("fit") ?? "");

const root = document.getElementById("root");
if (root !== null) {
  const meta = document.querySelector("meta[name=viewport]");
  if (meta instanceof HTMLMetaElement) {
    meta.content = meta.content.replace(
      "interactive-widget=resizes-content",
      "interactive-widget=resizes-visual",
    );
  }
  const workbench = runWorkbench(
    root,
    { url: base, token, name, pixels, tab: Number.isInteger(tab) && tab >= 0 ? tab : undefined },
    {
      fit,
      theme: readWorkbenchTheme(query.get("theme")),
      onSession: (session) => {
        window.apertureSession = session ?? undefined;
      },
    },
  );
  const leave = Stream.fromEventListener<PageTransitionEvent>(window, "pagehide").pipe(
    Stream.filter((event) => !event.persisted),
    Stream.runHead,
  );
  Effect.runFork(Effect.raceFirst(workbench, leave));
}
