import type { PointerButton, Session } from "@aperture-browser/session-client";
import type { EventPayload } from "@gpuix/react";
import { pointerModifiersOf } from "./keys.ts";

/** The buttons by `EventPayload.button`. */
const BUTTONS: readonly PointerButton[] = ["left", "middle", "right"];

/** What gpuix makes of a line of a wheel that turns by lines, in pixels. */
const LINE = 20;

export interface SessionPointer {
  readonly down: (event: EventPayload) => void;
  readonly up: (event: EventPayload) => void;
  readonly move: (event: EventPayload) => void;
  readonly leave: () => void;
  readonly wheel: (event: EventPayload) => void;
}

export interface PointerWiring {
  readonly session: Session;
  /** Where the element is in the window, whose places events tell. */
  readonly origin: () => { readonly x: number; readonly y: number };
  /**
   * A button is held whose drag gpuix does not follow out of the element, or no longer. It
   * does so for the left one alone.
   */
  readonly drags: (isDragging: boolean) => void;
}

export const makeSessionPointer = ({ session, origin, drags }: PointerWiring): SessionPointer => {
  const { input } = session;
  const held = new Set<PointerButton>();

  const placeOf = ({ x = 0, y = 0 }: EventPayload) => {
    const from = origin();
    return { x: x - from.x, y: y - from.y };
  };

  const release = (event: EventPayload, button: PointerButton) => {
    if (!held.delete(button)) {
      return;
    }
    const place = placeOf(event);
    input.button(place, button, false);
    if (held.size === 0) {
      // Nothing tells of a modifier that is let go of by itself.
      input.hold(pointerModifiersOf(undefined));
      drags(false);
      // It may have ended outside of the picture, which this finds out.
      input.move(place);
    }
  };

  return {
    down: (event) => {
      const button = BUTTONS[event.button ?? 0];
      if (button === undefined) {
        return;
      }
      input.hold(pointerModifiersOf(event.modifiers));
      input.button(placeOf(event), button, true);
      held.add(button);
      if (button !== "left") {
        drags(true);
      }
    },
    up: (event) => {
      const button = BUTTONS[event.button ?? 0];
      if (button !== undefined) {
        release(event, button);
      }
    },
    move: (event) => {
      // A button that came up outside of the window, which was not told.
      if (event.pressedButton === undefined) {
        for (const button of held) {
          release(event, button);
        }
      }
      input.move(placeOf(event));
    },
    leave: () => {
      if (held.size === 0) {
        input.leave();
      }
    },
    wheel: (event) => {
      const { deltaX = 0, deltaY = 0, precise = false } = event;
      const each = precise ? 1 : LINE;
      const modifiers = pointerModifiersOf(event.modifiers);
      input.hold(modifiers);
      input.wheel(
        placeOf(event),
        { x: -deltaX / each, y: -deltaY / each },
        precise ? "pixels" : "lines",
        modifiers,
      );
      if (held.size === 0) {
        input.hold(pointerModifiersOf(undefined));
      }
    },
  };
};
