import { useMemo, useSyncExternalStore } from "react";
import { createStoredJson, createStoredString as storedString } from "../storage.ts";

/** A plain string value in browser storage, with a React subscription. */
export function createStoredString(key: string) {
  const store = storedString(key);
  const use = () => useSyncExternalStore(store.subscribe, store.get, () => undefined);
  return { ...store, use };
}

export type StoredString = ReturnType<typeof createStoredString>;

export function useStored<Value>(
  key: string,
  fallback: Value,
  valid: (value: unknown) => value is Value,
): readonly [Value, (value: Value) => void] {
  const store = useMemo(() => createStoredJson<Value>(key), [key]);
  const stored = useSyncExternalStore(store.subscribe, store.get, () => undefined);
  return [valid(stored) ? stored : fallback, store.set];
}
