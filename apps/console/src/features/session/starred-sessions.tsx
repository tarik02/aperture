import { cn } from "@aperture-browser/ui/utils";
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { type ReactNode, type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";
import type { Session } from "#/features/session/session.queries.ts";

const SESSION_DRAG = "aperture-session";

/** A session's card as it is dragged. */
interface SessionDrag extends Record<string | symbol, unknown> {
  readonly kind: typeof SESSION_DRAG;
  readonly sessionId: string;
  readonly starred: boolean;
}

const isSessionDrag = (data: Record<string | symbol, unknown>): data is SessionDrag =>
  data.kind === SESSION_DRAG;

/** Lets a session's card be dragged among the starred, into them, or out of them. */
export function useSessionDrag(
  ref: RefObject<HTMLElement | null>,
  session: Session,
  enabled: boolean,
) {
  const [dragging, setDragging] = useState(false);
  const starred = session.starPosition !== null;
  useEffect(() => {
    const element = ref.current;
    if (element === null || !enabled) {
      return;
    }
    return draggable({
      element,
      getInitialData: (): SessionDrag => ({
        kind: SESSION_DRAG,
        sessionId: session.id,
        starred,
      }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [ref, session.id, starred, enabled]);
  return dragging;
}

/** The session dragged now, and whether it is starred; none while none is. */
export function useDraggedSession() {
  const [dragged, setDragged] = useState<{ id: string; starred: boolean }>();
  useEffect(
    () =>
      monitorForElements({
        canMonitor: ({ source }) => isSessionDrag(source.data),
        onDragStart: ({ source }) => {
          if (isSessionDrag(source.data)) {
            setDragged({ id: source.data.sessionId, starred: source.data.starred });
          }
        },
        onDrop: () => setDragged(undefined),
      }),
    [],
  );
  return dragged;
}

type Side = "before" | "after";

/** Which half of a card the pointer is over: a grid of cards reads along its rows. */
const sideOf = (element: Element, clientX: number): Side => {
  const box = element.getBoundingClientRect();
  return clientX < box.left + box.width / 2 ? "before" : "after";
};

/**
 * A starred session's card as a place to drop another: before it or after it, as the
 * pointer is over its first half or its second.
 */
export function StarredSlot({
  session,
  enabled,
  onPlace,
  children,
}: {
  session: Session;
  enabled: boolean;
  onPlace: (sessionId: string, side: Side) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<Side>();
  const place = useEffectEvent(onPlace);
  useEffect(() => {
    const element = ref.current;
    if (element === null || !enabled) {
      return;
    }
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => isSessionDrag(source.data) && source.data.sessionId !== session.id,
      onDragEnter: ({ self, location }) =>
        setSide(sideOf(self.element, location.current.input.clientX)),
      onDrag: ({ self, location }) => setSide(sideOf(self.element, location.current.input.clientX)),
      onDragLeave: () => setSide(undefined),
      onDrop: ({ source, self, location }) => {
        setSide(undefined);
        if (isSessionDrag(source.data)) {
          place(source.data.sessionId, sideOf(self.element, location.current.input.clientX));
        }
      },
    });
  }, [session.id, enabled]);
  return (
    <div ref={ref} data-console-starred-slot={session.id} className="aperture:relative">
      {children}
      {side === undefined ? null : (
        <span
          aria-hidden
          className={cn(
            "aperture:pointer-events-none aperture:absolute aperture:inset-y-0 aperture:z-30 aperture:w-1 aperture:rounded-full aperture:bg-primary",
            // Halfway into the gap between cards, whatever the gap is.
            side === "before" ? "aperture:-left-2.5" : "aperture:-right-2.5",
          )}
        />
      )}
    </div>
  );
}

/**
 * Where a dragged session is dropped, besides on one of the cards within: what it does
 * with the session is what is given, for those it accepts.
 */
export function SessionDropZone({
  accepts,
  onDrop,
  className,
  children,
  ...rest
}: {
  accepts: (dragged: { id: string; starred: boolean }) => boolean;
  onDrop: (sessionId: string) => void;
  className?: string;
  children: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  const ref = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  const accepted = useEffectEvent(accepts);
  const dropped = useEffectEvent(onDrop);
  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    return dropTargetForElements({
      element,
      canDrop: ({ source }) =>
        isSessionDrag(source.data) &&
        accepted({ id: source.data.sessionId, starred: source.data.starred }),
      // Over a card within, the card says where it goes.
      onDropTargetChange: ({ self, location }) =>
        setOver(location.current.dropTargets[0]?.element === self.element),
      onDragLeave: () => setOver(false),
      onDrop: ({ source, self, location }) => {
        setOver(false);
        if (
          isSessionDrag(source.data) &&
          location.current.dropTargets[0]?.element === self.element
        ) {
          dropped(source.data.sessionId);
        }
      },
    });
  }, []);
  return (
    <section
      ref={ref}
      data-over={over ? "" : undefined}
      className={cn("aperture:group/drop aperture:rounded-xl", className)}
      {...rest}
    >
      {children}
    </section>
  );
}
