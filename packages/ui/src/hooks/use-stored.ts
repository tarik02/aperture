import { useCallback, useSyncExternalStore } from "react";

type Listener = () => void;

/** Keeps choices where there is no page, as React Native's `AsyncStorage` does. */
export interface ChoiceStorage {
  readonly getItem: (key: string) => Promise<string | null> | string | null;
  readonly setItem: (key: string, value: string) => Promise<void> | void;
}

const isPage = typeof document !== "undefined";
let appStorage: ChoiceStorage | undefined;

const stringCache = new Map<string, string | undefined>();
const jsonCache = new Map<string, { readonly raw: string | null; readonly value: unknown }>();
const storeListeners = new Map<string, Set<Listener>>();
const elsewhereListeners = new Map<string, Set<Listener>>();
let listeningStorage = false;

function readRaw(key: string): string | null {
  if (!isPage) {
    return null;
  }
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

async function keepInApp(key: string, value: string) {
  try {
    await appStorage?.setItem(key, value);
  } catch {
    // Kept while the app runs only.
  }
}

function writeRaw(key: string, next: string | undefined) {
  if (!isPage) {
    if (next !== undefined) {
      void keepInApp(key, next);
    }
    return;
  }
  try {
    if (next === undefined) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, next);
    }
  } catch {
    // Kept for this page only when storage is unavailable.
  }
}

function readCachedString(key: string): string | undefined {
  if (!stringCache.has(key)) {
    stringCache.set(key, readRaw(key) ?? undefined);
  }
  return stringCache.get(key);
}

function parseJson(raw: string | null): unknown {
  if (raw === null) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function readCachedJson(key: string): unknown {
  if (!jsonCache.has(key)) {
    const raw = readRaw(key);
    jsonCache.set(key, { raw, value: parseJson(raw) });
  }
  return jsonCache.get(key)?.value;
}

/** Has `storage` keep choices from now on, and reads those it has under `keys`. */
export async function recallChoices(storage: ChoiceStorage, keys: readonly string[]) {
  appStorage = storage;
  const recall = async (key: string) => {
    try {
      const raw = await storage.getItem(key);
      jsonCache.set(key, { raw, value: parseJson(raw) });
    } catch {
      // As one that has nothing.
    }
  };
  await Promise.all(keys.map(recall));
}

function notify(map: Map<string, Set<Listener>>, key: string) {
  for (const listener of map.get(key) ?? []) {
    listener();
  }
}

function refreshExternalKey(key: string) {
  let changed = false;
  if (stringCache.has(key)) {
    const before = stringCache.get(key);
    const next = readRaw(key) ?? undefined;
    if (next !== before) {
      stringCache.set(key, next);
      changed = true;
    }
  }
  if (jsonCache.has(key)) {
    const before = jsonCache.get(key)?.raw;
    const raw = readRaw(key);
    if (raw !== before) {
      jsonCache.set(key, { raw, value: parseJson(raw) });
      changed = true;
    }
  }
  if (
    !stringCache.has(key) &&
    !jsonCache.has(key) &&
    (storeListeners.has(key) || elsewhereListeners.has(key))
  ) {
    changed = true;
  }
  notify(storeListeners, key);
  if (changed) {
    notify(elsewhereListeners, key);
  }
}

function handleStorage(event: StorageEvent) {
  if (event.storageArea !== null && event.storageArea !== window.localStorage) {
    return;
  }
  if (event.key === null) {
    const keys = new Set([
      ...stringCache.keys(),
      ...jsonCache.keys(),
      ...storeListeners.keys(),
      ...elsewhereListeners.keys(),
    ]);
    for (const key of keys) {
      refreshExternalKey(key);
    }
    return;
  }
  refreshExternalKey(event.key);
}

function ensureStorageListener() {
  if (listeningStorage || !isPage) {
    return;
  }
  listeningStorage = true;
  window.addEventListener("storage", handleStorage);
}

function maybeReleaseStorageListener() {
  if (!listeningStorage || !isPage) {
    return;
  }
  if (storeListeners.size === 0 && elsewhereListeners.size === 0) {
    listeningStorage = false;
    window.removeEventListener("storage", handleStorage);
  }
}

function subscribeKey(map: Map<string, Set<Listener>>, key: string, listener: Listener) {
  ensureStorageListener();
  const heard = map.get(key) ?? new Set<Listener>();
  map.set(key, heard);
  heard.add(listener);
  return () => {
    heard.delete(listener);
    if (heard.size === 0) {
      map.delete(key);
    }
    maybeReleaseStorageListener();
  };
}

export interface StoredString {
  readonly get: () => string | undefined;
  readonly set: (next: string | undefined) => void;
  readonly subscribe: (listener: Listener) => () => void;
  readonly onElsewhere: (listener: Listener) => () => void;
  readonly use: () => string | undefined;
}

/** A plain string value in `localStorage` with in-tab and cross-tab synchronization. */
export function createStoredString(key: string): StoredString {
  const get = () => readCachedString(key);
  const set = (next: string | undefined) => {
    stringCache.set(key, next);
    writeRaw(key, next);
    notify(storeListeners, key);
  };
  const subscribe = (listener: Listener) => subscribeKey(storeListeners, key, listener);
  const onElsewhere = (listener: Listener) => subscribeKey(elsewhereListeners, key, listener);
  const use = () => useSyncExternalStore(subscribe, get, () => undefined);
  return { get, set, subscribe, onElsewhere, use };
}

/**
 * A JSON choice this browser remembers across tabs under `key`. It lasts for the page
 * where storage is unavailable.
 */
export function useStored<Value>(
  key: string,
  fallback: Value,
  valid: (value: unknown) => value is Value,
): readonly [Value, (value: Value) => void] {
  const subscribe = useCallback(
    (listener: Listener) => subscribeKey(storeListeners, key, listener),
    [key],
  );
  const stored = useSyncExternalStore(
    subscribe,
    () => readCachedJson(key),
    () => undefined,
  );
  const value = valid(stored) ? stored : fallback;

  const store = useCallback(
    (next: Value) => {
      const raw = JSON.stringify(next);
      jsonCache.set(key, { raw, value: next });
      writeRaw(key, raw);
      notify(storeListeners, key);
    },
    [key],
  );

  return [value, store];
}
