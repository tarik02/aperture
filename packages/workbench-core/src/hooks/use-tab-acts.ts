import type { Target } from "@aperture-browser/session-client";
import type { Act } from "../act.ts";
import { useSession, useSessionSnapshot } from "../session.tsx";
import { useInputState } from "./use-actions.ts";

export interface TabActs {
  readonly reload: Act;
  readonly duplicate: Act;
  readonly close: Act;
  readonly closeOthers: Act;
  /** Closes the tabs that come after it. */
  readonly closeAfter: Act;
}

/** What there is to do with a tab, from its menu. */
export function useTabActs(target: Target | undefined): TabActs {
  const session = useSession();
  const { targets, selected } = useSessionSnapshot();
  const { changes } = useInputState();
  if (target === undefined || !changes) {
    return {
      reload: undefined,
      duplicate: undefined,
      close: undefined,
      closeOthers: undefined,
      closeAfter: undefined,
    };
  }
  const { tab, url } = target;
  const closing = (tabs: readonly Target[]): Act =>
    tabs.length === 0
      ? undefined
      : () => {
          for (const one of tabs) {
            session.closeTab(one.tab);
          }
        };
  const at = targets.findIndex((other) => other.tab === tab);
  return {
    // Only the watched tab is taken along its history.
    reload: selected === tab ? () => session.go({ along: "reload" }) : undefined,
    duplicate: url === "" ? undefined : () => session.go({ url }, { newTab: true, after: tab }),
    close: () => session.closeTab(tab),
    closeOthers: closing(targets.filter((other) => other.tab !== tab)),
    closeAfter: closing(at < 0 ? [] : targets.slice(at + 1)),
  };
}
