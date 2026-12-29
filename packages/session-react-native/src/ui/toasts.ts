import type { Notice, Notices } from "@aperture-browser/workbench-core";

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
  let toasts: readonly Toast[] = [];
  let told = 0;
  const listeners = new Set<() => void>();
  const change = (next: readonly Toast[]) => {
    toasts = next;
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    getSnapshot: () => toasts,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tell: (notice, id) => {
      told += 1;
      const toast: Toast = { ...notice, id: id ?? `notice-${told}` };
      const isThere = toasts.some((one) => one.id === toast.id);
      change(
        isThere
          ? toasts.map((one) => (one.id === toast.id ? toast : one))
          : [...toasts, toast].slice(-MOST),
      );
    },
    dismiss: (id) => {
      if (toasts.some((one) => one.id === id)) {
        change(toasts.filter((one) => one.id !== id));
      }
    },
  };
};
