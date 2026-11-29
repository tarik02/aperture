import { createContext, useContext, useEffect, useEffectEvent } from "react";

/**
 * Tells the title bar what a page within a page shows: whose it is, after the page's name,
 * and what of theirs it is, after that.
 */
export const PageCrumb = createContext<(crumb: ReadonlyArray<string> | undefined) => void>(
  () => undefined,
);

export function usePageCrumb(crumb: string | ReadonlyArray<string> | undefined) {
  const tell = useContext(PageCrumb);
  const parts = crumb === undefined ? undefined : typeof crumb === "string" ? [crumb] : crumb;
  const key = parts?.join("\0");
  const update = useEffectEvent(() => tell(parts));

  useEffect(() => {
    update();
    return () => tell(undefined);
  }, [tell, key]);
}
