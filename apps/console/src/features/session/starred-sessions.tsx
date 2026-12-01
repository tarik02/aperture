import { autoScrollForElements } from "@atlaskit/pragmatic-drag-and-drop-auto-scroll/element";
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { preserveOffsetOnSource } from "@atlaskit/pragmatic-drag-and-drop/element/preserve-offset-on-source";
import { setCustomNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Session } from "#/features/session/session.queries.ts";

const SESSION_DRAG = "aperture-session";

/** A session's card as it is dragged. */
interface SessionDrag extends Record<string | symbol, unknown> {
  readonly kind: typeof SESSION_DRAG;
  readonly sessionId: string;
}

const isSessionDrag = (data: Record<string | symbol, unknown>): data is SessionDrag =>
  data.kind === SESSION_DRAG;

/** What a dragged session is over: a card, or the part of the grid it is in. */
type Over =
  | { readonly kind: "card"; readonly sessionId: string; readonly starred: boolean }
  | { readonly kind: "starred" }
  | { readonly kind: "unstarred" };

interface OverData extends Record<string | symbol, unknown> {
  readonly over: Over;
}

/** Where a dragged session would go if it were dropped now, and is shown meanwhile. */
export type Placing =
  /** Among the starred, before the one at that place of the others. */
  | { readonly id: string; readonly into: "starred"; readonly at: number }
  | { readonly id: string; readonly into: "unstarred" };

/**
 * Where the picture of a session that was dropped last was in the window as it was let
 * go, for its card to come down from there into its place.
 */
let landing:
  | { readonly id: string; readonly left: number; readonly top: number; readonly at: number }
  | undefined;

/** How long after it was let go a card still comes down from there, once it is shown. */
const LANDING_WITHIN_MS = 1000;

/** Lets a session's card be dragged among the starred, into them, or out of them. */
export function useSessionDrag(
  ref: RefObject<HTMLElement | null>,
  sessionId: string,
  enabled: boolean,
) {
  useEffect(() => {
    const element = ref.current;
    if (element === null || !enabled) {
      return;
    }
    return draggable({
      element,
      getInitialData: (): SessionDrag => ({ kind: SESSION_DRAG, sessionId }),
      // The card alone, as it is laid out: not the tabs that hang below it on hover.
      onGenerateDragPreview: ({ nativeSetDragImage, location, source }) => {
        const card = source.element.querySelector("article");
        if (card === null) {
          return;
        }
        setCustomNativeDragPreview({
          nativeSetDragImage,
          getOffset: preserveOffsetOnSource({ element: card, input: location.current.input }),
          render: ({ container }) => {
            const box = card.getBoundingClientRect();
            const copy = card.cloneNode(true) as HTMLElement;
            copy.style.width = `${box.width}px`;
            copy.style.height = `${box.height}px`;
            container.append(copy);
          },
        });
      },
    });
  }, [ref, sessionId, enabled]);
}

/** Has an element be what a dragged session is over, where it is over nothing within. */
function useOver(ref: RefObject<HTMLElement | null>, over: Over) {
  const said = useRef(over);
  said.current = over;
  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => isSessionDrag(source.data),
      getData: (): OverData => ({ over: said.current }),
    });
  }, [ref]);
}

/** A session's card in the grid, which a dragged one makes room beside. */
export function SessionSlot({
  session,
  dragging,
  children,
}: {
  session: Session;
  /** It is the one dragged: an empty card stands in its place, where it would go. */
  dragging: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useOver(ref, {
    kind: "card",
    sessionId: session.id,
    starred: session.starPosition !== null,
  });
  return (
    <div ref={ref} data-console-session-slot={session.id} className="aperture:relative">
      {children}
      {dragging ? (
        <div
          aria-hidden
          data-console-session-room
          className="aperture:absolute aperture:inset-0 aperture:rounded-xl aperture:border-2 aperture:border-dashed aperture:border-foreground/20 aperture:bg-muted/50"
        />
      ) : null}
    </div>
  );
}

/** A part of the grid that a dragged session goes into where it is over no card. */
export function SessionDropZone({
  into,
  className,
  children,
  ...rest
}: {
  into: "starred" | "unstarred";
  className?: string;
  children: ReactNode;
} & Record<`data-${string}` | "aria-label", string | undefined>) {
  const ref = useRef<HTMLElement>(null);
  useOver(ref, { kind: into });
  return (
    <section ref={ref} className={className} {...rest}>
      {children}
    </section>
  );
}

/** Which half of a card the pointer is over: a grid of cards reads along its rows. */
const afterMiddle = (element: Element, clientX: number) => {
  const box = element.getBoundingClientRect();
  return clientX >= box.left + box.width / 2;
};

const same = (one: Placing | undefined, other: Placing | undefined) =>
  one?.id === other?.id &&
  one?.into === other?.into &&
  (one?.into !== "starred" || other?.into !== "starred" || one.at === other.at);

/**
 * Follows a session that is dragged: where it would go, which the grid shows it at, and
 * what is done once it is dropped there. `starred` is all the starred sessions of the
 * list, in their order, whatever of them is shown.
 */
export function useSessionPlacing({
  starred,
  scroller,
  onPlace,
}: {
  starred: ReadonlyArray<string>;
  scroller: RefObject<HTMLElement | null>;
  onPlace: (placing: Placing, starredBefore: boolean) => void;
}) {
  const [placing, setPlacing] = useState<Placing>();
  const [dragged, setDragged] = useState<string>();
  const order = useRef(starred);
  order.current = starred;
  const now = useRef<Placing>(undefined);
  const place = useEffectEvent(onPlace);
  /** Where the card was taken hold of, from its corner: its picture hangs from the pointer so. */
  const grab = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const show = (next: Placing | undefined) => {
      if (!same(now.current, next)) {
        now.current = next;
        setPlacing(next);
      }
    };
    /** Where it is shown before it is over anything: where it is. */
    const home = (id: string): Placing => {
      const at = order.current.indexOf(id);
      return at === -1 ? { id, into: "unstarred" } : { id, into: "starred", at };
    };
    return monitorForElements({
      canMonitor: ({ source }) => isSessionDrag(source.data),
      onDragStart: ({ source, location }) => {
        if (isSessionDrag(source.data)) {
          const box = (
            source.element.querySelector("article") ?? source.element
          ).getBoundingClientRect();
          grab.current = {
            x: location.initial.input.clientX - box.left,
            y: location.initial.input.clientY - box.top,
          };
          setDragged(source.data.sessionId);
          show(home(source.data.sessionId));
        }
      },
      onDrag: ({ source, location }) => {
        if (!isSessionDrag(source.data)) {
          return;
        }
        const id = source.data.sessionId;
        const target = location.current.dropTargets[0];
        if (target === undefined) {
          return;
        }
        const { over } = target.data as OverData;
        const others = order.current.filter((one) => one !== id);
        if (over.kind === "card" && over.sessionId === id) {
          // Over the room it was given, it stays there: a step aside would be another place.
          return;
        }
        if (over.kind === "unstarred" || (over.kind === "card" && !over.starred)) {
          show({ id, into: "unstarred" });
        } else if (over.kind === "card") {
          const at =
            others.indexOf(over.sessionId) +
            (afterMiddle(target.element, location.current.input.clientX) ? 1 : 0);
          show({ id, into: "starred", at });
        } else if (over.kind === "starred" && now.current?.into !== "starred") {
          // Between the starred cards, it stays where it was shown among them.
          show({ id, into: "starred", at: others.length });
        }
      },
      onDrop: ({ source, location }) => {
        const placed = now.current;
        now.current = undefined;
        // Placed first, in the same turn: what was shown while it was dragged is what is
        // shown once it is dropped, and nothing moves back and again.
        if (
          isSessionDrag(source.data) &&
          placed !== undefined &&
          location.current.dropTargets.length > 0
        ) {
          // Dropped on nothing, the browser takes its picture back itself.
          landing = {
            id: placed.id,
            left: location.current.input.clientX - grab.current.x,
            top: location.current.input.clientY - grab.current.y,
            at: performance.now(),
          };
          place(placed, order.current.includes(placed.id));
        }
        setPlacing(undefined);
        setDragged(undefined);
      },
    });
  }, []);

  useEffect(() => {
    const element = scroller.current;
    return element === null
      ? undefined
      : autoScrollForElements({
          element,
          canScroll: ({ source }) => isSessionDrag(source.data),
        });
  }, [scroller]);

  return { placing, dragged };
}

/**
 * The starred and the other sessions as they are shown, with one that is dragged where it
 * would go: `byOrder` is how the others are ordered.
 */
export function placed(
  starred: ReadonlyArray<Session>,
  unstarred: ReadonlyArray<Session>,
  all: ReadonlyArray<Session>,
  placing: Placing | undefined,
  byOrder: (one: Session, other: Session) => number,
) {
  const session = placing === undefined ? undefined : all.find((one) => one.id === placing.id);
  if (placing === undefined || session === undefined) {
    return { starred, unstarred };
  }
  const starredOthers = starred.filter((one) => one.id !== placing.id);
  const unstarredOthers = unstarred.filter((one) => one.id !== placing.id);
  if (placing.into === "unstarred") {
    return {
      starred: starredOthers,
      unstarred: [...unstarredOthers, session].toSorted(byOrder),
    };
  }
  // Before the one it goes before among them all, where that one is shown.
  const allOthers = all
    .filter((one) => one.starPosition !== null && one.id !== placing.id)
    .toSorted((one, other) => (one.starPosition ?? 0) - (other.starPosition ?? 0));
  const before = allOthers[placing.at];
  const at = before === undefined ? -1 : starredOthers.indexOf(before);
  return {
    starred: at === -1 ? [...starredOthers, session] : starredOthers.toSpliced(at, 0, session),
    unstarred: unstarredOthers,
  };
}

const MOVE_MS = 200;
const LAND_MS = 260;
const EASING = "cubic-bezier(0.2, 0, 0, 1)";

/**
 * Moves the cards within an element from where they were to where they are now, as they
 * take each other's places: each that has `data-console-session-slot`. One that was just
 * dropped comes down from where its picture was let go.
 */
export function useCardsMoving(ref: RefObject<HTMLElement | null>) {
  const were = useRef(new Map<string, { x: number; y: number }>());
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    const now = new Map<string, { x: number; y: number }>();
    for (const card of element.querySelectorAll<HTMLElement>("[data-console-session-slot]")) {
      const id = card.dataset.consoleSessionSlot ?? "";
      // Where it is laid out, which neither scrolling nor a move under way changes.
      const at = { x: 0, y: 0 };
      for (let up: Element | null = card; up instanceof HTMLElement; up = up.offsetParent) {
        at.x += up.offsetLeft;
        at.y += up.offsetTop;
      }
      now.set(id, at);
      const was = were.current.get(id);
      if (
        landing?.id === id &&
        // Not while its place is still held for it: it is not shown yet.
        card.querySelector("[data-console-session-room]") === null
      ) {
        for (const moving of card.getAnimations()) {
          moving.cancel();
        }
        const box = card.getBoundingClientRect();
        const from = landing;
        landing = undefined;
        // Over the others on its way.
        card.style.position = "relative";
        card.style.zIndex = "30";
        card
          .animate(
            // Just as its picture was, which the browser shows a little see-through.
            [
              {
                transform: `translate(${from.left - box.left}px, ${from.top - box.top}px)`,
                opacity: 0.8,
              },
              { transform: "none", opacity: 1 },
            ],
            { duration: LAND_MS, easing: EASING },
          )
          .finished.finally(() => {
            card.style.position = "";
            card.style.zIndex = "";
          })
          // Cancelled by a move after it, which leaves the card where it is laid out.
          .catch(() => undefined);
      } else if (was !== undefined && (was.x !== at.x || was.y !== at.y)) {
        for (const moving of card.getAnimations()) {
          moving.cancel();
        }
        card.animate(
          [{ transform: `translate(${was.x - at.x}px, ${was.y - at.y}px)` }, { transform: "none" }],
          { duration: MOVE_MS, easing: EASING },
        );
      }
    }
    if (landing !== undefined && performance.now() - landing.at > LANDING_WITHIN_MS) {
      landing = undefined;
    }
    were.current = now;
  });
}
