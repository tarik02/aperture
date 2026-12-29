import {
  createContext,
  Fragment,
  type ReactNode,
  use,
  useId,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";

const makePortal = () => {
  let shown: ReadonlyMap<string, ReactNode> = new Map();
  const listeners = new Set<() => void>();
  const tell = (next: ReadonlyMap<string, ReactNode>) => {
    shown = next;
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    get: () => shown,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show: (id: string, node: ReactNode) => tell(new Map(shown).set(id, node)),
    remove: (id: string) => {
      const next = new Map(shown);
      next.delete(id);
      tell(next);
    },
  };
};

export type PortalStore = ReturnType<typeof makePortal>;

export const usePortalStore = (): PortalStore => useState(makePortal)[0];

export const PortalContext = createContext<PortalStore | null>(null);

/**
 * Shows its children in the `PortalHost` around it, over all that is there, as React Native
 * has nothing of its own for that but a `Modal`, which is over the whole app.
 *
 * They are drawn by the host: what they take of a context has to be given within them, or
 * around the host.
 */
export function Portal({ children }: { readonly children: ReactNode }) {
  const portal = use(PortalContext);
  if (portal === null) {
    throw new Error("The workbench's parts are used outside a SessionWorkbench");
  }
  const id = useId();
  useLayoutEffect(() => portal.show(id, children), [portal, id, children]);
  useLayoutEffect(() => () => portal.remove(id), [portal, id]);
  return null;
}

export function PortalHost({ portal }: { readonly portal: PortalStore }) {
  const shown = useSyncExternalStore(portal.subscribe, portal.get, portal.get);
  return [...shown].map(([id, node]) => <Fragment key={id}>{node}</Fragment>);
}
