import {
  createContext,
  Fragment,
  type ReactNode,
  use,
  useId,
  useLayoutEffect,
  useState,
} from "react";
import { makeStore, type Store, useStore } from "./store.ts";

export type PortalStore = Store<ReadonlyMap<string, ReactNode>>;

export const usePortalStore = (): PortalStore =>
  useState(() => makeStore<ReadonlyMap<string, ReactNode>>(new Map()))[0];

export const PortalContext = createContext<PortalStore | null>(null);

/** Drawn by the `PortalHost`: a context has to be given within the children, or around it. */
export function Portal({ children }: { readonly children: ReactNode }) {
  const portal = use(PortalContext);
  if (portal === null) {
    throw new Error("The workbench's parts are used outside a SessionWorkbench");
  }
  return <PortalInto portal={portal}>{children}</PortalInto>;
}

export function PortalInto({
  portal,
  children,
}: {
  readonly portal: PortalStore;
  readonly children: ReactNode;
}) {
  const id = useId();
  useLayoutEffect(
    () => portal.set(new Map(portal.get()).set(id, children)),
    [portal, id, children],
  );
  useLayoutEffect(
    () => () => portal.set(new Map([...portal.get()].filter(([shown]) => shown !== id))),
    [portal, id],
  );
  return null;
}

export function PortalHost({ portal }: { readonly portal: PortalStore }) {
  return [...useStore(portal)].map(([id, node]) => <Fragment key={id}>{node}</Fragment>);
}
