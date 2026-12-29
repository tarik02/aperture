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

const OPENS_AFTER_MS = 100;
/**
 * How long an open submenu stays while the pointer is on another row: on its way there it
 * may cross some.
 */
const STAYS_MS = 250;

interface Row {
  readonly id: string;
  readonly opens: boolean;
  readonly choose: (by: ChosenBy) => void;
}

export type ChosenBy = "pointer" | "keyboard";

type TakesKey = (key: string) => boolean;

export interface MenuRoot {
  readonly isSheet: boolean;
  readonly close: () => void;
  /** The menus that are open, the deepest last: it has the keyboard. */
  readonly levels: RefObject<TakesKey[]>;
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
  /** Changes as rows come and go, for all to say again in which order they stand. */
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

  useEffect(() => {
    const takes: TakesKey = (key) => takeKey(key);
    const { current } = levels;
    current.push(takes);
    return () => {
      current.splice(current.indexOf(takes), 1);
    };
  }, [levels]);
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
      point: (id, opens) => {
        clearTimeout(intent.current);
        highlight(id);
        if (id !== opened && (opens || opened !== undefined)) {
          intent.current = setTimeout(
            () => open(opens ? id : undefined),
            opened === undefined ? OPENS_AFTER_MS : STAYS_MS,
          );
        }
      },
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
  const level = useLevel();
  const { enter, line, standInLine } = level;
  const chosen = useEffectEvent(choose);

  useLayoutEffect(() => {
    if (isOff) {
      return undefined;
    }
    // Effects run in the order of what is drawn, so that all rows that say so at once stand
    // as they are seen.
    return enter({ id, opens, choose: (by) => chosen(by) });
  }, [enter, id, opens, isOff, line]);
  useLayoutEffect(() => {
    standInLine();
    return standInLine;
  }, [standInLine, isOff]);

  return {
    isHighlighted: level.highlighted === id,
    isOpen: level.opened === id,
    point: () => level.point(id, opens),
    open: () => level.open(id),
    close: () => level.open(undefined),
    keep: level.keep,
  };
}
