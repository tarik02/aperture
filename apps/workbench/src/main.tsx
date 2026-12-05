import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PictureWay, Session } from "@aperture-browser/session-client";
import {
  ApertureSession,
  type ApertureTheme,
  createStoredString,
  useKeyboardInset,
} from "@aperture-browser/session-react";
import { mountEffectWorkbench } from "./effect-workbench.ts";
import "./styles.css";

declare global {
  interface Window {
    /** The session's client, for automation and tests. None while there is no connection. */
    apertureSession: Session | undefined;
  }
}

const THEME_KEY = "aperture.workbench.theme";

const isTheme = (value: string | null): value is ApertureTheme =>
  value === "light" || value === "dark" || value === "system";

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

const storedTheme = createStoredString(THEME_KEY);
const queryTheme = query.get("theme");
const initialTheme = isTheme(queryTheme) ? queryTheme : undefined;

function Workbench() {
  const [override, setOverride] = useState<ApertureTheme | undefined>(initialTheme);
  const remembered = storedTheme.use();
  const theme: ApertureTheme =
    override ?? (remembered !== undefined && isTheme(remembered) ? remembered : "system");
  useKeyboardInset();

  const changeTheme = useCallback((next: ApertureTheme) => {
    setOverride(undefined);
    storedTheme.set(next);
  }, []);

  const expose = useCallback((session: Session | null) => {
    window.apertureSession = session ?? undefined;
  }, []);

  return (
    <ApertureSession
      url={base}
      token={token}
      name={name}
      pixels={pixels}
      tab={Number.isInteger(tab) && tab >= 0 ? tab : undefined}
      fit={fit}
      theme={theme}
      onThemeChange={changeTheme}
      onSession={expose}
    />
  );
}

const root = document.getElementById("root");
if (root !== null) {
  if (query.get("ui") === "effect") {
    mountEffectWorkbench(
      root,
      { url: base, token, name, pixels, tab: Number.isInteger(tab) && tab >= 0 ? tab : undefined },
      { fit, theme: initialTheme ?? "system" },
    );
  } else {
    createRoot(root).render(<Workbench />);
  }
}
