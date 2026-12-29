import { useEffect, useMemo, useRef } from "react";

const LEFT_AFTER_MS = 40;

export interface Over {
  readonly enter: () => void;
  readonly leave: () => void;
}

/**
 * Tells whether the pointer is over a view. Below a view that takes no pointer
 * `react-native-gpui` has every move leave and enter again, which is told as neither.
 */
export function useOver(tell: (isOver: boolean) => void): Over {
  const now = useRef(tell);
  now.current = tell;
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  return useMemo(
    () => ({
      enter: () => {
        if (leaving.current === undefined) {
          now.current(true);
        }
        clearTimeout(leaving.current);
        leaving.current = undefined;
      },
      leave: () => {
        clearTimeout(leaving.current);
        leaving.current = setTimeout(() => {
          leaving.current = undefined;
          now.current(false);
        }, LEFT_AFTER_MS);
      },
    }),
    [],
  );
}
