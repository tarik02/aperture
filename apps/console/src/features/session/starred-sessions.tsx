import {
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  PointerActivationConstraints,
  PointerSensor,
} from "@dnd-kit/dom";
import { DragDropProvider, DragOverlay, useDraggable } from "@dnd-kit/react";
import { GripVertical } from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { Session } from "#/features/session/session.queries.ts";

/** Along which the cards are laid: a grid's rows, or a column of rows. */
type Axis = "x" | "y";

/** What of a session's card is drawn as it is dragged: what is marked so, or all of it. */
const faceOf = (element: Element) => element.querySelector("[data-console-drag-face]") ?? element;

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

/** How long after it was let go a card still comes down from there, once it is shown. */
const LANDING_WITHIN_MS = 1000;

/** What is pressed for itself, and not to drag the card it is on. */
const CONTROLS =
  'button, input, select, textarea, label, [role="button"], [role="menuitem"], [contenteditable="true"]';

const SESSION_SENSORS = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
    preventActivation: (event, source) => {
      if (!(event.target instanceof Element)) {
        return true;
      }
      const control = event.target.closest(CONTROLS);
      return control !== null && control !== source.element;
    },
  }),
];

/**
 * Clones a session card's face without its hover tabs or console data attributes, so it
 * can be shown inside the drag overlay without matching card selectors or taking input.
 */
const cloneFace = (card: Element): HTMLElement => {
  const copy = card.cloneNode(true) as HTMLElement;
  for (const one of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of one.getAttributeNames()) {
      if (name.startsWith("data-console-")) {
        one.removeAttribute(name);
      }
    }
  }
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.style.margin = "0";
  copy.style.width = "100%";
  copy.style.height = "100%";
  return copy;
};

function ClonedFace({ node }: { node: HTMLElement }) {
  const hostRef = useCallback(
    (host: HTMLDivElement | null) => {
      if (host !== null) {
        host.replaceChildren(node);
      }
    },
    [node],
  );
  return <div ref={hostRef} className="aperture:size-full" />;
}

/**
 * Lets a session's card be dragged among the starred, into them, or out of them: by its
 * handle, or anywhere on it but a control. Pressed and let go without a move, it opens.
 */
export function useSessionDrag(
  ref: RefObject<HTMLElement | null>,
  sessionId: string,
  enabled: boolean,
) {
  useDraggable({
    id: sessionId,
    element: ref,
    disabled: !enabled,
  });
}

/**
 * What shows that a session's card is dragged, and drags it as anywhere else on it does.
 * Nothing to press: from the keyboard, the card's menu stars and unstars it.
 */
export function DragHandle() {
  return (
    <span
      aria-hidden
      data-console-session-handle
      title="Drag to reorder"
      className="aperture:flex aperture:size-7 aperture:shrink-0 aperture:cursor-grab aperture:items-center aperture:justify-center aperture:rounded-md aperture:hover:bg-muted aperture:active:cursor-grabbing aperture:[&>svg]:size-4"
    >
      <GripVertical />
    </span>
  );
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
  return (
    <div data-console-session-slot={session.id} className="aperture:relative">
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

/** A part of the list: the starred, or the others. */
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
  return (
    <section data-console-drop-zone={into} className={className} {...rest}>
      {children}
    </section>
  );
}

type Rect = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
};

/** How much of one box is over another. */
const overlap = (one: Rect, other: Rect) =>
  Math.max(0, Math.min(one.right, other.right) - Math.max(one.left, other.left)) *
  Math.max(0, Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top));

const same = (one: Placing | undefined, other: Placing | undefined) =>
  one?.id === other?.id &&
  one?.into === other?.into &&
  (one?.into !== "starred" || other?.into !== "starred" || one.at === other.at);

export interface SessionDragState {
  readonly placing: Placing | undefined;
  readonly dragged: string | undefined;
  readonly preview: HTMLElement | null;
  readonly onDragStart: (event: DragStartEvent) => void;
  readonly onDragMove: (event: DragMoveEvent) => void;
  readonly onDragEnd: (event: DragEndEvent) => void;
  readonly onClickCapture: (event: MouseEvent) => void;
}

/** Provides drag-and-drop, auto-scroll, and the lifted card overlay for session cards. */
export function SessionDragProvider({
  state,
  children,
}: {
  state: SessionDragState;
  children: ReactNode;
}) {
  return (
    <DragDropProvider
      sensors={SESSION_SENSORS}
      onDragStart={state.onDragStart}
      onDragMove={state.onDragMove}
      onDragEnd={state.onDragEnd}
    >
      <div className="aperture:contents" onClickCapture={state.onClickCapture}>
        {children}
      </div>
      <DragOverlay
        dropAnimation={null}
        className="aperture:pointer-events-none"
        style={{ filter: LIFTED }}
      >
        {state.preview === null ? null : <ClonedFace node={state.preview} />}
      </DragOverlay>
    </DragDropProvider>
  );
}

/**
 * Follows a session that is dragged: where it would go, which the list shows it at, and
 * what is done once it is dropped there. Where it goes is told by the card that is held
 * up, and not the pointer alone: the part of the list most of it is over, or the nearer
 * where it is over neither, and among the starred the card most of it is over, before or
 * after it as its middle is. `list` holds the parts, their cards laid along `axis`;
 * anywhere in `scroller` it is dropped where it is shown. `starredWith` is the starred
 * a session is ordered among, in their order, whatever of them is shown: of its
 * workspace, or of its account's own. `sessions` is what they are read from. `onPlace`
 * tells whether it changed anything.
 */
export function useSessionPlacing({
  list,
  axis,
  starredWith,
  sessions,
  scroller,
  onPlace,
}: {
  list: RefObject<HTMLElement | null>;
  axis: Axis;
  starredWith: (id: string) => ReadonlyArray<string>;
  sessions: unknown;
  scroller: RefObject<HTMLElement | null>;
  onPlace: (placing: Placing, starredBefore: boolean) => boolean;
}): SessionDragState {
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
  const [preview, setPreview] = useState<HTMLElement | null>(null);
  const suppressClickRef = useRef(false);
  const order = useRef(starredWith);
  order.current = starredWith;
  const along = useRef(axis);
  along.current = axis;
  const now = useRef<Placing>(undefined);
  const place = useEffectEvent(onPlace);
  /** The sessions as they were read last, which a drop is shown over until they change. */
  const read = useRef(sessions);
  read.current = sessions;

  useEffect(
    () => () => {
      landing = undefined;
    },
    [],
  );

  const show = useCallback((next: Placing | undefined) => {
    if (!same(now.current, next)) {
      now.current = next;
      setPlacing(next);
    }
  }, []);

  /** Where it is shown before it is over anything: where it is. */
  const home = useCallback((id: string): Placing => {
    const at = order.current(id).indexOf(id);
    return at === -1 ? { id, into: "unstarred" } : { id, into: "starred", at };
  }, []);

  /** Where the card held up would go, as much of it is over what. */
  const aim = useCallback(
    (id: string, held: Rect) => {
      const root = list.current;
      if (root === null) {
        return;
      }
      const part = (into: "starred" | "unstarred") =>
        root.querySelector(`[data-console-drop-zone="${into}"]`);
      const starredPart = part("starred");
      const unstarredPart = part("unstarred");
      const overStarred = starredPart ? overlap(held, starredPart.getBoundingClientRect()) : 0;
      const overUnstarred = unstarredPart
        ? overlap(held, unstarredPart.getBoundingClientRect())
        : 0;
      // Over neither, it goes to the nearer: below them all, it is unstarred.
      const nearer = () => {
        const middle = held.top + held.height / 2;
        const away = (section: Element | null) => {
          if (section === null) {
            return Number.POSITIVE_INFINITY;
          }
          const box = section.getBoundingClientRect();
          return Math.max(box.top - middle, middle - box.bottom, 0);
        };
        return away(unstarredPart) <= away(starredPart) ? "unstarred" : "starred";
      };
      if (
        overUnstarred > overStarred ||
        (overStarred === 0 && overUnstarred === 0 && nearer() === "unstarred")
      ) {
        show({ id, into: "unstarred" });
        return;
      }
      const others = order.current(id).filter((one) => one !== id);
      let most: HTMLElement | undefined;
      let mostOver = 0;
      for (const slot of starredPart?.querySelectorAll<HTMLElement>(
        "[data-console-session-slot]",
      ) ?? []) {
        const over = overlap(held, slot.getBoundingClientRect());
        if (over > mostOver) {
          most = slot;
          mostOver = over;
        }
      }
      const by = most?.dataset.consoleSessionSlot;
      if (most === undefined || by === undefined) {
        // Over the starred but none of them: where it was among them, or last.
        if (now.current?.into !== "starred") {
          show({ id, into: "starred", at: others.length });
        }
        return;
      }
      if (by === id || !others.includes(by)) {
        // Over the room it was given most it stays there, and over one it is not ordered
        // among, as another account's own, too.
        return;
      }
      const box = most.getBoundingClientRect();
      const after =
        along.current === "x"
          ? held.left + held.width / 2 > box.left + box.width / 2
          : held.top + held.height / 2 > box.top + box.height / 2;
      show({ id, into: "starred", at: others.indexOf(by) + (after ? 1 : 0) });
    },
    [list, show],
  );

  const onDragStart = useCallback(
    (event: DragStartEvent) => {
      const { source } = event.operation;
      if (source === null || source.element === undefined) {
        return;
      }
      const id = String(source.id);
      suppressClickRef.current = true;
      setPreview(cloneFace(faceOf(source.element)));
      setDragged(id);
      show(home(id));
    },
    [home, show],
  );

  const onDragMove = useCallback(
    (event: DragMoveEvent) => {
      const { source, shape } = event.operation;
      if (source === null || shape === null) {
        return;
      }
      aim(String(source.id), shape.current.boundingRectangle);
    },
    [aim],
  );

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { shape, position } = event.operation;
      const placed = now.current;
      now.current = undefined;
      let changed = false;
      if (placed !== undefined) {
        const held = shape?.current.boundingRectangle;
        if (held !== undefined) {
          // Dropped off the list, it goes back to where it was, and comes down there.
          landing = {
            id: placed.id,
            left: held.left,
            top: held.top,
            at: performance.now(),
          };
        }
        const bounds = scroller.current?.getBoundingClientRect();
        const inside =
          bounds === undefined ||
          (position.current.x >= bounds.left &&
            position.current.x <= bounds.right &&
            position.current.y >= bounds.top &&
            position.current.y <= bounds.bottom);
        if (!event.canceled && inside) {
          settledFrom.current = read.current;
          changed = place(placed, order.current(placed.id).includes(placed.id));
        }
      }
      // All of it before the page is drawn again: the overlay gives way to the card,
      // shown where it was dropped and coming down from where the overlay was.
      flushSync(() => {
        setSettled(changed ? placed : undefined);
        setPlacing(undefined);
        setDragged(undefined);
        setPreview(null);
      });
      requestAnimationFrame(() => {
        suppressClickRef.current = false;
      });
    },
    [scroller],
  );

  const onClickCapture = useCallback((event: MouseEvent) => {
    if (suppressClickRef.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  return {
    placing: placing ?? settled,
    dragged,
    preview,
    onDragStart,
    onDragMove,
    onDragEnd,
    onClickCapture,
  };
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
  starredWith: (id: string) => ReadonlyArray<string>,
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
  // Before the one it goes before among those it is ordered among, where that one is shown.
  const before = starredWith(placing.id).filter((one) => one !== placing.id)[placing.at];
  const at = before === undefined ? -1 : starredOthers.findIndex((one) => one.id === before);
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
export function useCardsMoving(ref: RefObject<HTMLElement | null>, layout: string) {
  const were = useRef(new Map<string, { x: number; y: number }>());
  const laidOut = useRef(layout);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    // Laid out otherwise, nothing moved: it is all drawn anew.
    if (laidOut.current !== layout) {
      laidOut.current = layout;
      were.current = new Map();
    }
    if (landing !== undefined && performance.now() - landing.at > LANDING_WITHIN_MS) {
      landing = undefined;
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
    were.current = now;
  });
}
