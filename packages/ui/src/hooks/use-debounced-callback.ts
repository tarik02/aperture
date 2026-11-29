import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from "react";

export type DebouncedCallback<Args extends readonly unknown[]> = ((...args: Args) => void) & {
  readonly cancel: () => void;
};

/** Returns a debounced callback whose pending timer clears on unmount and reads the latest `fn`. */
export function useDebouncedCallback<Args extends readonly unknown[]>(
  fn: (...args: Args) => void,
  delayMs: number,
): DebouncedCallback<Args> {
  const call = useEffectEvent(fn);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancel = useCallback(() => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
  }, []);

  useEffect(() => cancel, [cancel]);

  const debounced = useCallback(
    (...args: Args) => {
      cancel();
      timer.current = setTimeout(() => {
        timer.current = undefined;
        call(...args);
      }, delayMs);
    },
    [cancel, delayMs],
  );

  return useMemo(
    () => Object.assign((...args: Args) => debounced(...args), { cancel }),
    [debounced, cancel],
  );
}
