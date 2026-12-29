import {
  createContext,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useIsShown } from "../floats.tsx";
import type { ViewRef } from "../surface.tsx";

const OPENS_AFTER_MS = 100;
/** The pointer may cross other rows on its way to an open submenu. */
const STAYS_MS = 250;

interface Row {
  readonly id: string;
  readonly opens: boolean;
  readonly view: RefObject<ViewRef | null>;
  readonly choose: (by: ChosenBy) => void;
}

export type ChosenBy = "pointer" | "keyboard";

export interface OpenLevel {
  readonly takeKey: (key: string) => boolean;
  /** False where no row of it is there. */
  readonly dragOver: (at: Point) => boolean;
  readonly dropOn: (at: Point) => boolean;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

const covers = ({ current }: RefObject<ViewRef | null>, { x, y }: Point) => {
  const box = current?.getBoundingClientRect();
  return box !== undefined && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
};

export interface MenuRoot {
  readonly isSheet: boolean;
  readonly close: () => void;
  /** The menus that are open, the deepest last: it has the keyboard. */
  readonly levels: RefObject<OpenLevel[]>;
}

export const MenuRootContext = createContext<MenuRoot | null>(null);

export function useMenuRoot(): MenuRoot {
  const root = use(MenuRootContext);
  if (root === null) {
    throw new Error("A menu's items are used outside a menu");
  }
  return root;
}

export interface MenuLevel {
  readonly highlighted: string | undefined;
  readonly opened: string | undefined;
  readonly open: (id: string | undefined) => void;
  readonly point: (id: string, opens: boolean) => void;
  readonly keep: () => void;
  readonly enter: (row: Row) => () => void;
  readonly line: number;
  readonly standInLine: () => void;
}

export const MenuLevelContext = createContext<MenuLevel | null>(null);

function useLevel(): MenuLevel {
  const level = use(MenuLevelContext);
  if (level === null) {
    throw new Error("A menu's items are used outside a menu");
  }
  return level;
}

export function useMenuLevel(leave: () => void, beginsAtFirst = false): MenuLevel {
  const { levels } = useMenuRoot();
  const rows = useRef<readonly Row[]>([]);
  const [highlighted, highlight] = useState<string | undefined>(undefined);
  const [opened, open] = useState<string | undefined>(undefined);
  const [line, standInLine] = useReducer((count: number) => count + 1, 0);
  const intent = useRef<ReturnType<typeof setTimeout>>(undefined);

  const enter = useCallback((row: Row) => {
    rows.current = [...rows.current, row];
    return () => {
      rows.current = rows.current.filter((one) => one !== row);
    };
  }, []);

  const go = (to: (at: number, last: number) => number) => {
    const last = rows.current.length - 1;
    const at = rows.current.findIndex((row) => row.id === highlighted);
    highlight(rows.current[to(at, last)]?.id);
  };
  const takeKey = useEffectEvent((key: string): boolean => {
    const row = rows.current.find((one) => one.id === highlighted);
    switch (key) {
      case "ArrowDown": {
        go((at, last) => (at >= last ? 0 : at + 1));
        return true;
      }
      case "ArrowUp": {
        go((at, last) => (at <= 0 ? last : at - 1));
        return true;
      }
      case "Home": {
        go(() => 0);
        return true;
      }
      case "End": {
        go((_at, last) => last);
        return true;
      }
      case "Enter":
      case " ": {
        row?.choose("keyboard");
        return true;
      }
      case "ArrowRight": {
        if (row === undefined) {
          go(() => 0);
        } else if (row.opens) {
          row.choose("keyboard");
        }
        return true;
      }
      case "ArrowLeft": {
        if (levels.current.length > 1) {
          leave();
        }
        return true;
      }
      case "Escape": {
        leave();
        return true;
      }
      default: {
        return false;
      }
    }
  });
  const beginAtFirst = useEffectEvent(() => highlight(rows.current[0]?.id));

  const point = (id: string, opens: boolean) => {
    clearTimeout(intent.current);
    highlight(id);
    if (id !== opened && (opens || opened !== undefined)) {
      intent.current = setTimeout(
        () => open(opens ? id : undefined),
        opened === undefined ? OPENS_AFTER_MS : STAYS_MS,
      );
    }
  };
  const dragOver = useEffectEvent((at: Point) => {
    const row = rows.current.find(({ view }) => covers(view, at));
    if (row !== undefined && row.id !== highlighted) {
      point(row.id, row.opens);
    }
    return row !== undefined;
  });

  const isShown = useIsShown();
  useEffect(() => {
    if (!isShown) {
      return undefined;
    }
    const level: OpenLevel = {
      takeKey: (key) => takeKey(key),
      dragOver: (at) => dragOver(at),
      dropOn: (at) => {
        const row = rows.current.find(({ view }) => covers(view, at));
        if (row?.opens === false) {
          row.choose("pointer");
        }
        return row !== undefined;
      },
    };
    const { current } = levels;
    current.push(level);
    return () => {
      current.splice(current.indexOf(level), 1);
    };
  }, [levels, isShown]);
  useEffect(() => {
    if (beginsAtFirst) {
      beginAtFirst();
    }
  }, [beginsAtFirst]);
  useEffect(() => () => clearTimeout(intent.current), []);

  return useMemo(
    () => ({
      highlighted,
      opened,
      open: (id) => {
        clearTimeout(intent.current);
        if (id !== undefined) {
          highlight(id);
        }
        open(id);
      },
      point,
      keep: () => {
        clearTimeout(intent.current);
        highlight(opened);
      },
      enter,
      line,
      standInLine,
    }),
    [highlighted, opened, enter, line],
  );
}

export interface MenuRow {
  readonly view: RefObject<ViewRef | null>;
  readonly isHighlighted: boolean;
  readonly isOpen: boolean;
  readonly point: () => void;
  readonly open: () => void;
  readonly close: () => void;
  readonly keep: () => void;
}

export function useMenuRow({
  isOff,
  opens,
  choose,
}: {
  readonly isOff: boolean;
  readonly opens: boolean;
  readonly choose: (by: ChosenBy) => void;
}): MenuRow {
  const id = useId();
  const view = useRef<ViewRef>(null);
  const level = useLevel();
  const { enter, line, standInLine } = level;
  const chosen = useEffectEvent(choose);

  useLayoutEffect(() => {
    if (isOff) {
      return undefined;
    }
    // Effects run in the order of what is drawn: all rows enter anew, so that they stand so.
    return enter({ id, opens, view, choose: (by) => chosen(by) });
  }, [enter, id, opens, isOff, line]);
  useLayoutEffect(() => {
    standInLine();
    return standInLine;
  }, [standInLine, isOff]);

  return {
    view,
    isHighlighted: level.highlighted === id,
    isOpen: level.opened === id,
    point: () => level.point(id, opens),
    open: () => level.open(id),
    close: () => level.open(undefined),
    keep: level.keep,
  };
}
