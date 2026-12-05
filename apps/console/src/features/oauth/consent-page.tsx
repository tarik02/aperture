import { useEffect, useRef } from "react";
import { useAccountQuery } from "#/features/auth/auth.queries.ts";
import { mountConsent } from "./consent-view.ts";

/** In-app navigation can reach the same consent view as a direct OAuth redirect. */
export function ConsentPage() {
  const account = useAccountQuery().data;
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = container.current;
    return element === null || account === undefined ? undefined : mountConsent(element, account);
  }, [account]);
  return <div ref={container} className="aperture:h-full" />;
}
