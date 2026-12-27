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
const Kept = createContext<{
  /** With what was let go there just now. */
  readonly kept: ReadonlyArray<AtHand>;
  /** What is dragged, or was let go and comes to rest. */
  readonly held: AtHand | undefined;
  /** It is dragged, and not let go yet. */
  readonly isDragging: boolean;
}>({ kept: NOTHING, held: undefined, isDragging: false });

/** What is kept at hand, and what is on its way there or anywhere else. */
export const useKept = () => useContext(Kept);

export const useIsHeld = (one: AtHand) => {
  const { held } = useKept();
  return held !== undefined && atHandKey(held) === atHandKey(one);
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
  const [held, setHeld] = useState<AtHand>();
  const [isDragging, setIsDragging] = useState(false);
  const shared = useMemo(() => ({ kept, held, isDragging }), [kept, held, isDragging]);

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
        setHeld(source?.data.one);
        setIsDragging(true);
      }}
      onDragEnd={({ canceled, operation: { source, target } }) => {
        const asked =
          !canceled && source !== null && target?.type === PLACE
            ? { one: source.data.one, kept: true, before: target.data.before }
            : undefined;
        restsIn.current = asked && rowId("kept", asked.one);
        // Its row is there before it is on its way to it.
        flushSync(() => {
          setIsDragging(false);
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

/** Has an element take what is let go with the pointer on it, unless it is on a tab there. */
export const usePlace = (id: string, before: AtHand | null) =>
  useDroppable<Place>({
    id: `${PLACE}:${id}`,
    type: PLACE,
    data: { before },
    collisionDetector: pointerIntersection,
    collisionPriority: CollisionPriority.Normal,
  });
