import { useCallback, useEffect, useSyncExternalStore } from "react";

/**
 * Tells the styles what of the window the on-screen keyboard leaves to be seen, where the
 * browser lays the page out behind the keyboard and does not make the window shorter for
 * it: how much of the window's foot is covered, as `--keyboard-inset`, and how far down the
 * window what is seen begins, as `--keyboard-top`, which is more than nothing where the
 * browser moved the window up to show what is typed into. A sheet at the foot stands above
 * the keyboard then, and is no taller than what is left.
 */
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (viewport === null) {
      return undefined;
    }
    const root = document.documentElement;
    let revealing = 0;
    const tell = () => {
      // A page that is zoomed into shows less of itself with no keyboard there.
      const whole = Math.abs(viewport.scale - 1) < 0.01;
      const top = whole ? Math.max(0, viewport.offsetTop) : 0;
      const covered = whole ? Math.max(0, window.innerHeight - viewport.height - top) : 0;
      root.style.setProperty("--keyboard-inset", `${Math.round(covered)}px`);
      root.style.setProperty("--keyboard-top", `${Math.round(top)}px`);
      // What is typed into in a dialog may be under where the dialog now ends: it is brought
      // back into what the dialog shows, once the dialog is as tall as it is to be.
      cancelAnimationFrame(revealing);
      revealing = requestAnimationFrame(() => {
        const typed = document.activeElement;
        if (
          typed instanceof HTMLElement &&
          typed.matches("input, textarea") &&
          typed.closest('[data-slot="dialog-content"]') !== null
        ) {
          typed.scrollIntoView({ block: "nearest" });
        }
      });
    };
    tell();
    viewport.addEventListener("resize", tell);
    viewport.addEventListener("scroll", tell);
    return () => {
      cancelAnimationFrame(revealing);
      viewport.removeEventListener("resize", tell);
      viewport.removeEventListener("scroll", tell);
      root.style.removeProperty("--keyboard-inset");
      root.style.removeProperty("--keyboard-top");
    };
  }, []);
}

/**
 * What of the window's top and foot is not seen, mostly for an on-screen keyboard: for what
 * is placed by a script, and stays clear of it.
 */
export function useKeyboardCovered() {
  const subscribe = useCallback((tell: () => void) => {
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", tell);
    viewport?.addEventListener("scroll", tell);
    return () => {
      viewport?.removeEventListener("resize", tell);
      viewport?.removeEventListener("scroll", tell);
    };
  }, []);
  // One string, so that what is told is the same until it changes.
  const told = useSyncExternalStore(
    subscribe,
    () => {
      const viewport = window.visualViewport;
      if (viewport === null || Math.abs(viewport.scale - 1) >= 0.01) {
        return "0 0";
      }
      const top = Math.max(0, Math.round(viewport.offsetTop));
      return `${top} ${Math.max(0, Math.round(window.innerHeight - viewport.height - top))}`;
    },
    () => "0 0",
  );
  const [top = 0, bottom = 0] = told.split(" ").map(Number);
  return { top, bottom };
}

/** How much shorter what is seen of the window gets for a keyboard, and no less. */
const KEYBOARD_LEAST = 150;

/** The tallest the window has been seen at each width it had, without a keyboard. */
const tallest = new Map<number, number>();

const keyboardUp = (): boolean => {
  const viewport = window.visualViewport;
  const seen = viewport === null ? window.innerHeight : viewport.height * viewport.scale;
  const most = Math.max(tallest.get(window.innerWidth) ?? 0, window.innerHeight);
  tallest.set(window.innerWidth, most);
  return most - seen >= KEYBOARD_LEAST;
};

/**
 * Whether an on-screen keyboard is up: what is seen of the window is much shorter than it
 * was at this width. That is so whether the browser makes the window shorter for the
 * keyboard, or lays the page out behind it.
 */
export function useKeyboardUp(): boolean {
  const subscribe = useCallback((tell: () => void) => {
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", tell);
    window.addEventListener("resize", tell);
    return () => {
      viewport?.removeEventListener("resize", tell);
      window.removeEventListener("resize", tell);
    };
  }, []);
  return useSyncExternalStore(subscribe, keyboardUp, () => false);
}
