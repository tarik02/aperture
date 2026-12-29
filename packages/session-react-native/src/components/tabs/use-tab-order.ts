import { useSession, useSessionSnapshot } from "@aperture-browser/workbench-core";
import { useEffect, useMemo, useState } from "react";
import { moved } from "./strip.ts";

const TOLD_WITHIN_MS = 2000;

interface Carried {
  readonly tab: number;
  readonly to: number;
  readonly isHeld: boolean;
}

export interface TabOrder {
  readonly order: readonly number[];
  readonly dragged: number | undefined;
  readonly lift: (tab: number) => void;
  readonly carry: (tab: number, to: number) => void;
  readonly drop: () => void;
}

export function useTabOrder(): TabOrder {
  const session = useSession();
  const { targets } = useSessionSnapshot();
  const [carried, setCarried] = useState<Carried | undefined>(undefined);
  const tabs = useMemo(() => targets.map(({ tab }) => tab), [targets]);
  const told = tabs.join(" ");

  // The session tells the new order, and until then it is taken for done. What it does not
  // do it tells nothing of here, and the tab goes back.
  useEffect(() => {
    setCarried((before) => (before?.isHeld === true ? before : undefined));
  }, [told]);
  const isAwaited = carried?.isHeld === false;
  useEffect(() => {
    if (!isAwaited) {
      return undefined;
    }
    const timer = setTimeout(() => setCarried(undefined), TOLD_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [isAwaited]);

  return {
    order:
      carried === undefined || !tabs.includes(carried.tab)
        ? tabs
        : moved(tabs, carried.tab, carried.to),
    dragged: carried?.isHeld === true ? carried.tab : undefined,
    lift: (tab) => setCarried({ tab, to: tabs.indexOf(tab), isHeld: true }),
    carry: (tab, to) =>
      setCarried((before) =>
        before?.tab === tab && before.to === to ? before : { tab, to, isHeld: true },
      ),
    drop: () => {
      if (carried === undefined) {
        return;
      }
      const { tab, to } = carried;
      if (tabs.indexOf(tab) === to) {
        setCarried(undefined);
        return;
      }
      setCarried({ tab, to, isHeld: false });
      session.moveTab(tab, tabs.filter((other) => other !== tab)[to]);
    },
  };
}
