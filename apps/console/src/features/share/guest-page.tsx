import { useEffect, useRef } from "react";
import { mountGuest } from "./guest-view.ts";

/** In-app links arrive through the console's current router. */
export function GuestPage({ shareId }: { shareId: string }) {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = container.current;
    return element === null ? undefined : mountGuest(element, shareId);
  }, [shareId]);

  return <div ref={container} className="aperture:h-full" />;
}
