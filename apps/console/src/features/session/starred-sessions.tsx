import { autoScrollForElements } from "@atlaskit/pragmatic-drag-and-drop-auto-scroll/element";
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { disableNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/disable-native-drag-preview";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { Session } from "#/features/session/session.queries.ts";

const SESSION_DRAG = "aperture-session";

/** A session's card as it is dragged. */
interface SessionDrag extends Record<string | symbol, unknown> {
  readonly kind: typeof SESSION_DRAG;
  readonly sessionId: string;
}

const isSessionDrag = (data: Record<string | symbol, unknown>): data is SessionDrag =>
  data.kind === SESSION_DRAG;

type Axis = "x" | "y";

/** What of a session's card is drawn as it is dragged: what is marked so, or all of it. */
const faceOf = (element: Element) => element.querySelector("[data-console-drag-face]") ?? element;

/** What a dragged session is over: a card, or the part of the grid it is in. */
type Over =
  | {
      readonly kind: "card";
      readonly sessionId: string;
      readonly starred: boolean;
      /** Along which the cards it is among are laid: a grid's rows, or a column of rows. */
      readonly axis: Axis;
    }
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

/** The shadow of a card that is held up, which it loses as it comes down. */
const LIFTED = "drop-shadow(0 16px 24px rgb(0 0 0 / 0.22))";

/**
 * A copy of a dragged session's card, without the tabs that hang below it on hover, that
 * follows the pointer in place of the browser's picture of it: the browser's is see-through
 * and goes on its own as it is let go, which the card coming down would blink after.
 */
let lifted: HTMLElement | undefined;

const lift = (card: Element, left: number, top: number) => {
  const box = card.getBoundingClientRect();
  const copy = card.cloneNode(true) as HTMLElement;
  // Found by nothing that looks for the card itself, and pressed by nobody.
  for (const one of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of one.getAttributeNames()) {
      if (name.startsWith("data-console-")) {
        one.removeAttribute(name);
      }
    }
  }
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  Object.assign(copy.style, {
    position: "fixed",
    left: "0",
    top: "0",
    margin: "0",
    width: `${box.width}px`,
    height: `${box.height}px`,
    zIndex: "50",
    pointerEvents: "none",
    filter: LIFTED,
    willChange: "transform",
  });
  document.body.append(copy);
  lifted = copy;
  follow(left, top);
};

const follow = (left: number, top: number) => {
  if (lifted !== undefined) {
    lifted.style.transform = `translate(${left}px, ${top}px)`;
  }
};

const drop = () => {
  lifted?.remove();
  lifted = undefined;
};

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
      // The page draws the card that follows the pointer itself, see `lift`.
      onGenerateDragPreview: ({ nativeSetDragImage }) =>
        disableNativeDragPreview({ nativeSetDragImage }),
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
  axis = "x",
  children,
}: {
  session: Session;
  /** It is the one dragged: an empty card stands in its place, where it would go. */
  dragging: boolean;
  axis?: Axis;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useOver(ref, {
    kind: "card",
    sessionId: session.id,
    starred: session.starPosition !== null,
    axis,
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

/** Whether the pointer is over the second half of a card, along the way the cards are laid. */
const afterMiddle = (element: Element, input: { clientX: number; clientY: number }, axis: Axis) => {
  const box = element.getBoundingClientRect();
  return axis === "x"
    ? input.clientX >= box.left + box.width / 2
    : input.clientY >= box.top + box.height / 2;
};

const same = (one: Placing | undefined, other: Placing | undefined) =>
  one?.id === other?.id &&
  one?.into === other?.into &&
  (one?.into !== "starred" || other?.into !== "starred" || one.at === other.at);

/**
 * Follows a session that is dragged: where it would go, which the grid shows it at, and
 * what is done once it is dropped there. `starred` is all the starred sessions of the
 * list, in their order, whatever of them is shown; `sessions` is what they are read from.
 * `onPlace` tells whether it changed anything.
 */
export function useSessionPlacing({
  starred,
  sessions,
  scroller,
  onPlace,
}: {
  starred: ReadonlyArray<string>;
  sessions: unknown;
  scroller: RefObject<HTMLElement | null>;
  onPlace: (placing: Placing, starredBefore: boolean) => boolean;
}) {
  const [placing, setPlacing] = useState<Placing>();
  /**
   * Where one was dropped, shown so until the sessions are read anew: they are told of
   * what it changed a turn after it is dropped, and the page is drawn in between.
   */
  const [settled, setSettled] = useState<Placing>();
  const settledFrom = useRef(sessions);
  if (settled !== undefined && sessions !== settledFrom.current) {
    setSettled(undefined);
  }
  const [dragged, setDragged] = useState<string>();
  const order = useRef(starred);
  order.current = starred;
  const now = useRef<Placing>(undefined);
  const place = useEffectEvent(onPlace);
  /** The sessions as they were read last, which a drop is shown over until they change. */
  const read = useRef(sessions);
  read.current = sessions;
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
          const card = faceOf(source.element);
          const box = card.getBoundingClientRect();
          grab.current = {
            x: location.initial.input.clientX - box.left,
            y: location.initial.input.clientY - box.top,
          };
          lift(
            card,
            location.current.input.clientX - grab.current.x,
            location.current.input.clientY - grab.current.y,
          );
          setDragged(source.data.sessionId);
          show(home(source.data.sessionId));
        }
      },
      onDrag: ({ source, location }) => {
        if (!isSessionDrag(source.data)) {
          return;
        }
        follow(
          location.current.input.clientX - grab.current.x,
          location.current.input.clientY - grab.current.y,
        );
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
            (afterMiddle(target.element, location.current.input, over.axis) ? 1 : 0);
          show({ id, into: "starred", at });
        } else if (over.kind === "starred" && now.current?.into !== "starred") {
          // Between the starred cards, it stays where it was shown among them.
          show({ id, into: "starred", at: others.length });
        }
      },
      onDrop: ({ source, location }) => {
        const placed = now.current;
        now.current = undefined;
        let changed = false;
        if (isSessionDrag(source.data) && placed !== undefined) {
          // From where the copy is drawn, which the drop tells of a little otherwise.
          const held = lifted?.getBoundingClientRect();
          // Dropped on nothing, it goes back to where it was, and comes down there.
          landing = {
            id: placed.id,
            left: held?.left ?? location.current.input.clientX - grab.current.x,
            top: held?.top ?? location.current.input.clientY - grab.current.y,
            at: performance.now(),
          };
          if (location.current.dropTargets.length > 0) {
            settledFrom.current = read.current;
            changed = place(placed, order.current.includes(placed.id));
          }
        }
        // All of it before the page is drawn again: the copy that was held up gives way to
        // the card, shown where it was dropped and coming down from where the copy was.
        flushSync(() => {
          setSettled(changed ? placed : undefined);
          setPlacing(undefined);
          setDragged(undefined);
        });
        drop();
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

  return { placing: placing ?? settled, dragged };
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
 * Moves a card from how the first frame has it to how it is laid out. The first frame is
 * also said of it outright: the browser may draw it once before the move is under way,
 * which would show it where it ends for a frame.
 */
const glide = (
  card: HTMLElement,
  from: (box: DOMRect) => Keyframe,
  duration: number,
  above = false,
) => {
  const style = card.style as unknown as Record<string, string>;
  // Where it is drawn when nothing moves it.
  for (const moving of card.getAnimations()) {
    moving.cancel();
  }
  for (const key of ["transform", "opacity", "filter", "position", "zIndex"]) {
    style[key] = "";
  }
  const first = from(card.getBoundingClientRect());
  const said = Object.keys(first).filter((key) => key !== "offset");
  for (const key of said) {
    style[key] = String(first[key]);
  }
  if (above) {
    // Over the others on its way.
    card.style.position = "relative";
    card.style.zIndex = "30";
  }
  const last = Object.fromEntries(said.map((key) => [key, key === "opacity" ? "1" : "none"]));
  const moving = card.animate([first, last], { duration, easing: EASING, fill: "both" });
  const done = () => {
    for (const key of [...said, "position", "zIndex"]) {
      style[key] = "";
    }
  };
  // Cancelled by another move, which says the card anew.
  moving.finished.then(() => {
    done();
    moving.cancel();
  }, done);
};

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
        const { left, top } = landing;
        // Just as the copy that was held up was.
        glide(
          card,
          (box) => ({
            transform: `translate(${left - box.left}px, ${top - box.top}px)`,
            filter: LIFTED,
          }),
          LAND_MS,
          true,
        );
        landing = undefined;
      } else if (was !== undefined && (was.x !== at.x || was.y !== at.y)) {
        glide(
          card,
          () => ({ transform: `translate(${was.x - at.x}px, ${was.y - at.y}px)` }),
          MOVE_MS,
        );
      }
    }
    if (landing !== undefined && performance.now() - landing.at > LANDING_WITHIN_MS) {
      landing = undefined;
    }
    were.current = now;
  });
}
