import { MouseButton, TouchPhase } from "./gen/aperture/live/v1/live_pb.ts";
import type { Point } from "./model.ts";
import type { Outgoing } from "./socket.ts";

/** A finger on the picture, where it is on this screen and when it was there. */
export interface Finger extends Point {
  /** Tells the fingers that are down at once apart. */
  readonly id: number;
  /** In milliseconds, on any clock. */
  readonly time: number;
}

export type FingerPhase = "down" | "move" | "up" | "cancel";

export type Fingers = Readonly<Record<FingerPhase, (finger: Finger) => void>> & {
  /** Lets go of what is still to come of the fingers: a long press, a page that was flung. */
  readonly still: () => void;
};

export interface FingersWiring {
  readonly send: (message: Outgoing) => void;
  /** A place on this screen as one of the watched target's page. */
  readonly position: (at: Point) => Point | undefined;
  /** A finger rests at a place, where a menu the session reports is shown. */
  readonly menuAt: (at: Point) => void;
  /** A finger moved the page by this much, in the target's pixels, or flung it on. */
  readonly dragged: (by: Point) => void;
}

/** Pixels and lines of a wheel to a notch of it. */
export const NOTCH = { pixels: 100, lines: 3 };

/** How far a finger may stray, in pixels here, and still be a tap and not a drag. */
const TAP_SLOP = 10;
/** How long a finger rests in place before it is a press of the right button. */
const LONG_PRESS_MS = 500;
/** What a page that was flung keeps of its speed after each millisecond, and where it stops. */
const FLING = { keeps: 0.996, least: 0.05, stops: 0.01 };

const FRAME_MS = 16;

/** Runs `step` with the next frame, and gives what calls it off. Outside of a page there may be no frames. */
const onFrame = (step: (now: number) => void): (() => void) => {
  if (typeof requestAnimationFrame === "undefined") {
    const timer = setTimeout(() => step(performance.now()), FRAME_MS);
    return () => clearTimeout(timer);
  }
  const frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
};

const strayed = (from: Point, to: Point) => Math.hypot(to.x - from.x, to.y - from.y);

/**
 * A finger is no mouse: it has no buttons and nothing to turn. One that is put down and
 * lifted in place is a click of the left button; one that rests is a click of the right;
 * one that moves turns the wheel, so that the page scrolls under it as a page under a
 * finger does, and goes on for a while when it is flung. More fingers move the page as
 * one does: nothing is pressed while they are down.
 */
export const asPointer = ({ send, position, menuAt, dragged }: FingersWiring): Fingers => {
  const fingers = new Map<number, Point>();
  let gesture:
    | {
        kind: "tap" | "scroll" | "held";
        /** Where it began, here and in the page: the page scrolls what is there. */
        readonly began: Point;
        readonly at: Point;
        /** The middle of the fingers when they were last looked at. */
        middle: Point | undefined;
        moved: number;
        speed: Point;
      }
    | undefined;
  let resting: ReturnType<typeof setTimeout> | undefined;
  let endFling: (() => void) | undefined;

  const still = () => {
    clearTimeout(resting);
    endFling?.();
    endFling = undefined;
  };

  /** The middle of the fingers, in the target's pixels. */
  const middle = () => {
    let x = 0;
    let y = 0;
    for (const finger of fingers.values()) {
      x += finger.x / fingers.size;
      y += finger.y / fingers.size;
    }
    return position({ x, y });
  };

  const click = (at: Point, button: MouseButton) => {
    send({ case: "pointerMotion", value: at });
    send({ case: "pointerButton", value: { ...at, button, pressed: true } });
    send({ case: "pointerButton", value: { ...at, button, pressed: false } });
  };

  const scroll = (at: Point, by: Point) => {
    send({
      case: "pointerScroll",
      value: { ...at, dx: by.x / NOTCH.pixels, dy: by.y / NOTCH.pixels },
    });
    dragged(by);
  };

  const fling = (at: Point, speed: Point) => {
    let before = performance.now();
    let going = speed;
    const step = (now: number) => {
      const elapsed = Math.min(now - before, 50);
      before = now;
      const kept = FLING.keeps ** elapsed;
      going = { x: going.x * kept, y: going.y * kept };
      if (Math.hypot(going.x, going.y) < FLING.stops) {
        endFling = undefined;
        return;
      }
      scroll(at, { x: going.x * elapsed, y: going.y * elapsed });
      endFling = onFrame(step);
    };
    endFling = onFrame(step);
  };

  const down = (finger: Finger) => {
    still();
    fingers.set(finger.id, finger);
    const at = position(finger);
    if (fingers.size > 1 || at === undefined) {
      if (gesture !== undefined) {
        gesture.kind = gesture.kind === "held" ? "held" : "scroll";
        gesture.middle = undefined;
      }
      return;
    }
    const began = { x: finger.x, y: finger.y };
    gesture = { kind: "tap", began, at, middle: at, moved: 0, speed: { x: 0, y: 0 } };
    // The page shows what is under the finger as under a pointer.
    send({ case: "pointerMotion", value: at });
    resting = setTimeout(() => {
      if (gesture?.kind === "tap") {
        gesture.kind = "held";
        menuAt(began);
        click(at, MouseButton.RIGHT);
      }
    }, LONG_PRESS_MS);
  };

  const move = (finger: Finger) => {
    if (gesture === undefined || !fingers.has(finger.id)) {
      return;
    }
    fingers.set(finger.id, finger);
    if (gesture.kind === "tap") {
      if (strayed(gesture.began, finger) <= TAP_SLOP) {
        return;
      }
      clearTimeout(resting);
      gesture.kind = "scroll";
      gesture.middle = undefined;
    }
    if (gesture.kind !== "scroll") {
      return;
    }
    const now = middle();
    const before = gesture.middle;
    gesture.middle = now;
    if (now === undefined || before === undefined) {
      gesture.moved = finger.time;
      return;
    }
    // The page goes with the finger: what the wheel turns by is the other way.
    const by = { x: before.x - now.x, y: before.y - now.y };
    scroll(gesture.at, by);
    const elapsed = Math.max(finger.time - gesture.moved, 1);
    gesture.moved = finger.time;
    // Evened out over the last moves: the last one alone is no measure of a fling.
    gesture.speed = {
      x: gesture.speed.x * 0.6 + (by.x / elapsed) * 0.4,
      y: gesture.speed.y * 0.6 + (by.y / elapsed) * 0.4,
    };
  };

  const up = (lifted: boolean) => (finger: Finger) => {
    if (!fingers.delete(finger.id) || gesture === undefined) {
      return;
    }
    if (fingers.size > 0) {
      gesture.middle = undefined;
      return;
    }
    clearTimeout(resting);
    const ended = gesture;
    gesture = undefined;
    if (!lifted) {
      return;
    }
    if (ended.kind === "tap") {
      click(ended.at, MouseButton.LEFT);
    } else if (
      ended.kind === "scroll" &&
      finger.time - ended.moved < 100 &&
      Math.hypot(ended.speed.x, ended.speed.y) > FLING.least
    ) {
      fling(ended.at, ended.speed);
    }
  };

  return { down, move, up: up(true), cancel: up(false), still };
};

/**
 * Fingers as a touchscreen's, where the session takes them: the browser scrolls, flings,
 * zooms and presses by them as under fingers of its own. A finger that rests still has
 * the page's menu shown where it is, and one alone that moves tells the page moved.
 */
export const asTouchscreen = ({ send, position, menuAt, dragged }: FingersWiring): Fingers => {
  /**
   * The fingers that are down, each by the slot the session knows it by: the smallest
   * one free. The ids there are here are no slots: Safari's are as large as it likes.
   */
  const fingers = new Map<number, Point & { readonly slot: number }>();
  let resting: { readonly timer: ReturnType<typeof setTimeout>; readonly began: Point } | undefined;
  const still = () => {
    clearTimeout(resting?.timer);
    resting = undefined;
  };

  const freeSlot = () => {
    const taken = new Set([...fingers.values()].map((finger) => finger.slot));
    let slot = 0;
    while (taken.has(slot)) {
      slot += 1;
    }
    return slot;
  };

  const tell = (slot: number, phase: TouchPhase, at: Point | undefined) => {
    send({ case: "touch", value: { id: slot, phase, ...(at ?? { x: 0, y: 0 }) } });
  };

  return {
    down: (finger) => {
      still();
      const at = position(finger);
      if (at === undefined) {
        return;
      }
      const began = { x: finger.x, y: finger.y };
      const slot = freeSlot();
      fingers.set(finger.id, { slot, ...began });
      tell(slot, TouchPhase.DOWN, at);
      if (fingers.size === 1) {
        resting = { timer: setTimeout(() => menuAt(began), LONG_PRESS_MS), began };
      }
    },
    move: (finger) => {
      const before = fingers.get(finger.id);
      if (before === undefined) {
        return;
      }
      fingers.set(finger.id, { slot: before.slot, x: finger.x, y: finger.y });
      const at = position(finger);
      tell(before.slot, TouchPhase.MOVE, at);
      if (
        resting !== undefined &&
        (fingers.size > 1 || strayed(resting.began, finger) > TAP_SLOP)
      ) {
        still();
      }
      const from = position(before);
      if (fingers.size === 1 && from !== undefined && at !== undefined) {
        // The page goes with the finger: it was moved the other way.
        dragged({ x: from.x - at.x, y: from.y - at.y });
      }
    },
    up: ({ id }) => {
      const finger = fingers.get(id);
      if (finger === undefined) {
        return;
      }
      fingers.delete(id);
      still();
      tell(finger.slot, TouchPhase.UP, undefined);
    },
    // A finger the system here stops following takes all the others with it.
    cancel: ({ id }) => {
      if (!fingers.has(id)) {
        return;
      }
      fingers.clear();
      still();
      tell(0, TouchPhase.CANCEL, undefined);
    },
    still,
  };
};
