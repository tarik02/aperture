import {
  asPointer,
  asTouchscreen,
  type Finger,
  type FingerPhase,
  type FingersWiring,
  NOTCH,
} from "./fingers.ts";
import { MouseButton } from "./gen/aperture/live/v1/live_pb.ts";
import { type Keyboard, KEYS, type Modifiers, US } from "./keys.ts";
import type { Point } from "./model.ts";

const BUTTONS = {
  left: MouseButton.LEFT,
  middle: MouseButton.MIDDLE,
  right: MouseButton.RIGHT,
  back: MouseButton.BACK,
  forward: MouseButton.FORWARD,
};

export type PointerButton = keyof typeof BUTTONS;

export type WheelUnit = keyof typeof NOTCH;

/** A key that went down or came up, as `KeyboardEvent` tells of one. */
export interface KeyPress extends Modifiers {
  /** The physical key, such as `KeyA`. */
  readonly code: string;
  /** What it writes, or its name, such as `a` or `Enter`. */
  readonly key: string;
}

/**
 * What a person does to the watched tab, by whatever tells of it. Places are on this
 * screen, from the origin the picture's place is told from. Nothing begins outside of the
 * picture; a button or a finger that went down on it goes on wherever it goes.
 */
export interface SessionInput {
  readonly move: (at: Point) => void;
  /** The pointer left the picture. */
  readonly leave: () => void;
  readonly button: (
    at: Point,
    button: PointerButton,
    pressed: boolean,
    modifiers?: Modifiers,
  ) => void;
  /** Turns the wheel, right and down where it is by more than nothing. */
  readonly wheel: (at: Point, by: Point, unit: WheelUnit, modifiers?: Modifiers) => void;
  /**
   * What a finger does. Where the session has no touchscreen it is a click, a click of the
   * right button when it rests, and the wheel when it moves.
   */
  readonly finger: (phase: FingerPhase, finger: Finger) => void;
  /**
   * A key that went down. False for one that is not the session's: a key that only
   * composes text, one there is no key for there, and the keys that paste, which go with
   * what there is to paste.
   */
  readonly keyDown: (key: KeyPress) => boolean;
  readonly keyUp: (key: KeyPress) => void;
  /**
   * Holds these modifiers and lets go of the others, for a system that tells of them only
   * with something else: before the key, the button or the wheel that they are held with.
   */
  readonly hold: (modifiers: Modifiers) => void;
  /**
   * Presses a key and lets go of it, by its `KeyboardEvent.code`, with the modifiers it is
   * told: for a system that tells of no modifier by itself. Command with a letter is
   * Control, as the shortcuts of the session's browser are.
   */
  readonly press: (code: string, modifiers?: Modifiers) => void;
  /**
   * Text as it is, whatever wrote it. What is still being composed replaces what was being
   * composed before.
   */
  readonly text: (written: string, composing?: boolean) => void;
  /** Lets go of every key that is held, as when the keyboard goes elsewhere. */
  readonly releaseKeys: () => void;
}

export interface ActsWiring extends FingersWiring {
  readonly keyboard: Keyboard;
  /** Whether a place is on the picture. */
  readonly over: (at: Point) => boolean;
  readonly dismissMenu: () => void;
  /** Fingers go into the tab as on a touchscreen, and not as the pointer and the wheel. */
  readonly touchscreen: () => boolean;
}

export interface Acts extends SessionInput {
  /** Lets go of the keys and of what is still to come of fingers. */
  readonly end: () => void;
}

export const makeActs = (wiring: ActsWiring): Acts => {
  const { send, keyboard, position, over, menuAt, dismissMenu } = wiring;
  const pointing = asPointer(wiring);
  const touching = asTouchscreen(wiring);
  /** The buttons that went down on the picture and are still held. */
  const held = new Set<PointerButton>();
  /** The session was told of a pointer on the picture, and of no leaving since. */
  let isThere = false;

  const leave = () => {
    isThere = false;
    send({ case: "pointerLeave", value: {} });
  };

  const text = (written: string, composing = false) =>
    send({ case: "text", value: { text: written, composing } });

  return {
    move: (place) => {
      if (held.size === 0 && !over(place)) {
        if (isThere) {
          leave();
        }
        return;
      }
      const at = position(place);
      if (at !== undefined) {
        isThere = true;
        send({ case: "pointerMotion", value: at });
      }
    },
    leave,
    button: (place, button, pressed, modifiers) => {
      if (modifiers !== undefined) {
        keyboard.settle(modifiers);
      }
      if (pressed) {
        dismissMenu();
      }
      const isGoingOn = held.delete(button);
      if (!isGoingOn && !over(place)) {
        return;
      }
      if (pressed) {
        held.add(button);
      }
      if (button === "right") {
        menuAt({ x: place.x, y: place.y });
      }
      const at = position(place);
      if (at !== undefined) {
        send({ case: "pointerButton", value: { ...at, button: BUTTONS[button], pressed } });
      }
    },
    wheel: (place, by, unit, modifiers) => {
      if (modifiers !== undefined) {
        keyboard.settle(modifiers);
      }
      const at = over(place) ? position(place) : undefined;
      if (at !== undefined) {
        const notch = NOTCH[unit];
        send({ case: "pointerScroll", value: { ...at, dx: by.x / notch, dy: by.y / notch } });
      }
    },
    finger: (phase, finger) => {
      if (phase === "down") {
        dismissMenu();
        // What else is told of a finger that did not go down here comes to nothing.
        if (!over(finger)) {
          return;
        }
      }
      const fingers = wiring.touchscreen() ? touching : pointing;
      fingers[phase](finger);
    },
    // A key goes as the physical key it is where the session's keyboard, a US one, writes
    // the same with it, so that it is held and released as here; a key that writes
    // something else here goes as the text it writes.
    keyDown: (pressed) => {
      keyboard.settle(pressed);
      if (pressed.key === "Escape") {
        dismissMenu();
      }
      const code = KEYS[pressed.code];
      // Caps Lock here is not the session's to toggle: a Mac switches the layout with it
      // and leaves the lock off. What a key writes with the lock on here goes as that text.
      if (code === undefined || pressed.code === "CapsLock") {
        return false;
      }
      const shortcut = pressed.ctrlKey || pressed.metaKey;
      // Pasting comes with what there is to paste.
      if (shortcut && pressed.code === "KeyV") {
        return false;
      }
      if (pressed.metaKey && pressed.code.startsWith("Key")) {
        keyboard.chord(code);
        return true;
      }
      const written = Array.from(pressed.key).length === 1 && !shortcut ? pressed.key : undefined;
      const same = US[pressed.code]?.[pressed.shiftKey ? 1 : 0] === written;
      if (written === undefined || same) {
        keyboard.press(code, true);
      } else {
        text(written);
      }
      return true;
    },
    keyUp: (released) => {
      keyboard.settle(released);
      const code = KEYS[released.code];
      if (code !== undefined) {
        keyboard.press(code, false);
      }
    },
    press: (name, modifiers) => {
      const code = KEYS[name];
      if (code === undefined) {
        return;
      }
      if (modifiers === undefined) {
        keyboard.tap(code);
        return;
      }
      const command = modifiers.metaKey && name.startsWith("Key");
      const held = {
        ShiftLeft: modifiers.shiftKey,
        ControlLeft: modifiers.ctrlKey || command,
        AltLeft: modifiers.altKey,
        MetaLeft: modifiers.metaKey && !command,
      };
      const codes = Object.entries(held).flatMap(([key, isHeld]) =>
        isHeld && KEYS[key] !== undefined ? [KEYS[key]] : [],
      );
      for (const one of codes) {
        keyboard.press(one, true);
      }
      keyboard.tap(code);
      // By no `toReversed`, which Hermes does not have.
      for (const one of [...codes].reverse()) {
        keyboard.press(one, false);
      }
    },
    text,
    hold: keyboard.hold,
    releaseKeys: keyboard.releaseAll,
    end: () => {
      held.clear();
      isThere = false;
      keyboard.releaseAll();
      pointing.still();
      touching.still();
    },
  };
};
