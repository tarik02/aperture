import { ContextMenuItem } from "@aperture-browser/ui/components/context-menu";
import { Bookmark, BookmarkX } from "lucide-react";
import { type AtHand, useIsKept, useKeepAtHand } from "#/features/at-hand/at-hand.queries.ts";

/** Keeps something at hand or lets go of it, from the context menu it has. */
export function KeepItem({ one }: { one: AtHand }) {
  const kept = useIsKept(one);
  const keep = useKeepAtHand();
  return keep === undefined ? null : (
    <ContextMenuItem data-console-keep onClick={() => keep({ one, kept: !kept })}>
      {kept ? <BookmarkX /> : <Bookmark />}
      {kept ? "Stop keeping at hand" : "Keep at hand"}
    </ContextMenuItem>
  );
}
