import { useCallback, useEffect, useRef, useState } from "react";

/** True for `stayMs` after it was woken, as it is at first. */
export function useAwake(stayMs: number): readonly [isAwake: boolean, wake: () => void] {
  const [isAwake, setAwake] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const wake = useCallback(() => {
    setAwake(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAwake(false), stayMs);
  }, [stayMs]);

  useEffect(() => {
    timer.current = setTimeout(() => setAwake(false), stayMs);
    return () => clearTimeout(timer.current);
  }, [stayMs]);

  return [isAwake, wake];
}
