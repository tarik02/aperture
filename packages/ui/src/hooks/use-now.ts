import { useCallback, useSyncExternalStore } from "react";

interface Ticker {
  now: number;
  readonly listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | undefined;
}

const tickers = new Map<number, Ticker>();

function tickerFor(intervalMs: number): Ticker {
  let ticker = tickers.get(intervalMs);
  if (ticker === undefined) {
    ticker = { now: Date.now(), listeners: new Set(), timer: undefined };
    tickers.set(intervalMs, ticker);
  }
  return ticker;
}

/** Current epoch milliseconds refreshed on a shared interval while `enabled`. */
export function useNow(enabled = true, intervalMs = 1000): number {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!enabled) {
        return () => undefined;
      }
      const ticker = tickerFor(intervalMs);
      ticker.now = Date.now();
      ticker.listeners.add(listener);
      ticker.timer ??= setInterval(() => {
        ticker.now = Date.now();
        for (const heard of ticker.listeners) {
          heard();
        }
      }, intervalMs);
      return () => {
        ticker.listeners.delete(listener);
        if (ticker.listeners.size === 0 && ticker.timer !== undefined) {
          clearInterval(ticker.timer);
          ticker.timer = undefined;
          tickers.delete(intervalMs);
        }
      };
    },
    [enabled, intervalMs],
  );

  return useSyncExternalStore(
    subscribe,
    () => (enabled ? tickerFor(intervalMs).now : 0),
    () => 0,
  );
}
