import { CollisionPriority, type Data } from "@dnd-kit/abstract";
import { pointerIntersection } from "@dnd-kit/collision";
import type { Draggable, Droppable } from "@dnd-kit/dom";
import { DragDropProvider, useDragOperation, useDroppable } from "@dnd-kit/react";
import type { ReactNode } from "react";
import { type AtHand, useKeepAtHand } from "#/features/at-hand/at-hand.queries.ts";

/** What is dragged carries: a row of the sidebar as much as a tab of the workbench. */
export type Dragged = { readonly one: AtHand };

/** A place among what is kept at hand: before another, or at the end. */
type Place = { readonly before: AtHand | null };
const PLACE = "place-at-hand";

/** Keeps at hand what is dragged within this and let go on a place for it. */
export function KeepByDragging({ children }: { children: ReactNode }) {
  const keep = useKeepAtHand();
  return (
    <DragDropProvider<Data, Draggable<Dragged>, Droppable<Place>>
      onDragEnd={({ canceled, operation: { source, target } }) => {
        if (!canceled && source !== null && target?.type === PLACE) {
          keep?.({ one: source.data.one, kept: true, before: target.data.before });
        }
      }}
    >
      {children}
    </DragDropProvider>
  );
}

export const useIsDragging = () => Boolean(useDragOperation().source);

/** Has an element take what is let go with the pointer on it, unless it is on a tab there. */
export const usePlace = (id: string, before: AtHand | null) =>
  useDroppable<Place>({
    id: `${PLACE}:${id}`,
    type: PLACE,
    data: { before },
    collisionDetector: pointerIntersection,
    collisionPriority: CollisionPriority.Normal,
  });
