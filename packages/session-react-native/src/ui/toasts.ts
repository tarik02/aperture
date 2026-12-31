import type { Notice, Notices } from "@aperture-browser/workbench-core";
import { makeStore } from "./store.ts";

export interface ToastNotice extends Notice {
  readonly onClose?: (() => void) | undefined;
}

export interface Toast extends ToastNotice {
  readonly id: string;
}

export interface ToastStore extends Notices {
  readonly tell: (notice: ToastNotice, id?: string) => void;
  readonly getSnapshot: () => readonly Toast[];
  readonly subscribe: (listener: () => void) => () => void;
}

const MOST = 3;

export const makeToasts = (): ToastStore => {
  const { get, set, subscribe } = makeStore<readonly Toast[]>([]);
  let told = 0;
  return {
    getSnapshot: get,
    subscribe,
    tell: (notice, id) => {
      told += 1;
      const toast: Toast = { ...notice, id: id ?? `notice-${told}` };
      const isThere = get().some((one) => one.id === toast.id);
      set(
        isThere
          ? get().map((one) => (one.id === toast.id ? toast : one))
          : [...get(), toast].slice(-MOST),
      );
    },
    dismiss: (id) => {
      if (get().some((one) => one.id === id)) {
        set(get().filter((one) => one.id !== id));
      }
    },
  };
};
