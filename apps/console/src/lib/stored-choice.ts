import { useSyncExternalStore } from "react";

/** What is told of a key that changed in this page: the browser tells only other pages. */
const heard = new Map<string, Set<() => void>>();
/** What was chosen where the browser keeps nothing, as a private window may refuse to. */
const unkept = new Map<string, string>();
const subscriptions = new Map<string, (told: () => void) => () => void>();

const subscribe = (key: string) => {
  const known = subscriptions.get(key);
  if (known !== undefined) {
    return known;
  }
  const made = (told: () => void) => {
    const ones = heard.get(key) ?? new Set();
    heard.set(key, ones);
    ones.add(told);
    const fromElsewhere = (event: StorageEvent) => {
      if (event.key === key) {
        told();
      }
    };
    window.addEventListener("storage", fromElsewhere);
    return () => {
      ones.delete(told);
      window.removeEventListener("storage", fromElsewhere);
    };
  };
  subscriptions.set(key, made);
  return made;
};

/**
 * One of some choices, which this browser keeps between visits: the one made last, or
 * `fallback` where none was or what was kept is no longer a choice. Where the browser keeps
 * nothing, it holds for as long as the page is open.
 */
export function useStoredChoice<const Choice extends string>(
  key: string,
  choices: ReadonlyArray<Choice>,
  fallback: Choice,
) {
  const read = (): Choice => {
    let kept: string | null | undefined;
    try {
      kept = localStorage.getItem(key);
    } catch {
      kept = unkept.get(key);
    }
    return choices.find((one) => one === kept) ?? fallback;
  };
  const chosen = useSyncExternalStore(subscribe(key), read, () => fallback);
  const choose = (next: Choice) => {
    try {
      localStorage.setItem(key, next);
    } catch {
      unkept.set(key, next);
    }
    for (const told of heard.get(key) ?? []) {
      told();
    }
  };
  return [chosen, choose] as const;
}
