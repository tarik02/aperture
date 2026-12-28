import { CollisionPriority, type Data } from "@dnd-kit/abstract";
import { pointerIntersection } from "@dnd-kit/collision";
import type { Draggable, DropAnimationFunction, Droppable } from "@dnd-kit/dom";
import { DragDropProvider, DragOverlay, useDroppable } from "@dnd-kit/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { pace } from "#/components/unfolding.tsx";
import {
  type AtHand,
  atHandKey,
  type KeepAsked,
  keptAfter,
  useAtHandQuery,
  useKeepAtHand,
} from "#/features/at-hand/at-hand.queries.ts";

/** What is dragged carries: a row of the sidebar as much as a tab of the workbench. */
export type Dragged = {
  readonly one: AtHand;
  /** What is drawn of it under the pointer. */
  readonly icon: ReactNode;
  readonly label: string;
};

/** A place among what is kept at hand: before another, or at the end. */
type Place = { readonly before: AtHand | null };
const PLACE = "place-at-hand";

const NOTHING: ReadonlyArray<AtHand> = [];

/** What is dragged, or was let go and comes to rest. */
type Held = {
  readonly one: AtHand;
  readonly isDragging: boolean;
  /** It was taken from among what is kept, where it comes back to. */
  readonly isKept: boolean;
  /** Where it would come among what is kept, were it let go now, or where it was let go. */
  readonly place: Place | undefined;
};

/** It has a place among what is kept, which is empty until it comes to rest there. */
export const hasRoom = ({ isKept, place }: Held) => isKept || place !== undefined;

const Kept = createContext<{
  /** With what was let go there just now. */
  readonly kept: ReadonlyArray<AtHand>;
  readonly held: Held | undefined;
}>({ kept: NOTHING, held: undefined });

/** What is kept at hand, and what is on its way there or anywhere else. */
export const useKept = () => useContext(Kept);

/** What is dragged, where it is this. */
export const useHeld = (one: AtHand) => {
  const { held } = useKept();
  return held !== undefined && atHandKey(held.one) === atHandKey(one) ? held : undefined;
};

/** Names a row of the sidebar among all that is dragged, by the part of it that it is in. */
export const rowId = (part: string, one: AtHand) => `${part}:${atHandKey(one)}`;

/** Keeps at hand what is dragged within this and let go on a place for it. */
export function KeepByDragging({ children }: { children: ReactNode }) {
  const keep = useKeepAtHand();
  const told = useAtHandQuery().data ?? NOTHING;
  // Drawn with the drop itself, for it to come to rest there: the list is told a turn later.
  const [dropped, setDropped] = useState<{ asked: KeepAsked; told: typeof told }>();
  const kept = useMemo(
    () => (dropped?.told === told ? keptAfter(told, dropped.asked) : told),
    [dropped, told],
  );
  const [held, setHeld] = useState<Held>();
  const shared = useMemo(() => ({ kept, held }), [kept, held]);

  const copy = useRef<HTMLDivElement>(null);
  const restsIn = useRef<string>(undefined);
  /** To its row among what is kept, or back to where it was taken. */
  const comeToRest = useCallback<DropAnimationFunction>(async ({ source, element }) => {
    const rows = source.manager?.registry.draggables;
    const row = restsIn.current === undefined ? undefined : rows?.get(restsIn.current)?.element;
    const from = copy.current?.getBoundingClientRect();
    const to = (row ?? element).getBoundingClientRect();
    if (from !== undefined) {
      await copy.current?.animate(
        {
          translate: ["0 0", `${to.left - from.left}px ${to.top - from.top}px`],
          width: [`${from.width}px`, `${to.width}px`],
          boxShadow: "none",
        },
        { ...pace(), fill: "forwards" },
      ).finished;
    }
    // The row is seen again in the same frame in which its copy goes.
    flushSync(() => setHeld(undefined));
  }, []);

  return (
    <DragDropProvider<Data, Draggable<Dragged>, Droppable<Place>>
      onDragStart={({ operation: { source } }) => {
        if (source !== null) {
          const { one } = source.data;
          const isKept = source.id === rowId("kept", one);
          setHeld({ one, isDragging: true, isKept, place: undefined });
        }
      }}
      onDragOver={({ operation: { target } }) => {
        const place = target?.type === PLACE ? target.data : undefined;
        setHeld((now) => now && { ...now, place });
      }}
      onDragEnd={({ canceled, operation: { source, target } }) => {
        const asked =
          !canceled && source !== null && target?.type === PLACE
            ? { one: source.data.one, kept: true, before: target.data.before }
            : undefined;
        restsIn.current = asked && rowId("kept", asked.one);
        // Its row is there before it is on its way to it.
        flushSync(() => {
          setHeld((now) => now && { ...now, isDragging: false, place: asked && target?.data });
          setDropped(asked && { asked, told });
        });
        if (asked !== undefined) {
          keep?.(asked);
        }
      }}
    >
      <Kept value={shared}>{children}</Kept>
      <DragOverlay<Data, Draggable<Dragged>> dropAnimation={comeToRest}>
        {({ data: { icon, label } }) => (
          <div
            ref={copy}
            className="aperture:flex aperture:size-full aperture:items-center aperture:gap-2 aperture:rounded-md aperture:bg-sidebar-accent aperture:px-2 aperture:text-sm aperture:text-sidebar-foreground aperture:shadow-md"
          >
            {icon}
            <span className="aperture:truncate">{label}</span>
          </div>
        )}
      </DragOverlay>
    </DragDropProvider>
  );
}

/**
 * Has an element take what is let go with the pointer on it. A tab that is still on others of
 * the list it is ordered in goes among those.
 */
export const usePlace = (id: string, before: AtHand | null) =>
  useDroppable<Place>({
    id: `${PLACE}:${id}`,
    type: PLACE,
    data: { before },
    collisionDetector: pointerIntersection,
    collisionPriority: CollisionPriority.Low,
  });
