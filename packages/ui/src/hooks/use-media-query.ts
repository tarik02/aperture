import { useCallback, useSyncExternalStore } from "react";

/** Subscribes to a CSS media query via `useSyncExternalStore`. */
export function useMediaQuery(query: string, serverFallback = false): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined") {
        return () => undefined;
      }
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );

  return useSyncExternalStore(
    subscribe,
    () => (typeof window === "undefined" ? serverFallback : window.matchMedia(query).matches),
    () => serverFallback,
  );
}
