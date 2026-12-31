import {
  type KeyPress,
  keyWriting,
  type Modifiers,
  type Session,
} from "@aperture-browser/session-client";
import type { KeyEvent, EventModifiers } from "@gpuix/react";
import { isMac } from "./system.ts";

/** `KeyboardEvent.code` of the keys that gpuix tells by a name of its own. */
const NAMED: Readonly<Record<string, string>> = {
  backspace: "Backspace",
  delete: "Delete",
  down: "ArrowDown",
  end: "End",
  enter: "Enter",
  escape: "Escape",
  home: "Home",
  insert: "Insert",
  left: "ArrowLeft",
  menu: "ContextMenu",
  pagedown: "PageDown",
  pageup: "PageUp",
  right: "ArrowRight",
  space: "Space",
  tab: "Tab",
  up: "ArrowUp",
  ...Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`f${at + 1}`, `F${at + 1}`])),
};

const NONE: Modifiers = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };

export const modifiersOf = (told: EventModifiers | undefined): Modifiers =>
  told === undefined
    ? NONE
    : { shiftKey: told.shift, ctrlKey: told.ctrl, altKey: told.alt, metaKey: told.cmd };

/** The modifiers of a pointer: Command does there what Control does in the session's browser. */
export const pointerModifiersOf = (told: EventModifiers | undefined): Modifiers => {
  const modifiers = modifiersOf(told);
  return isMac
    ? { ...modifiers, ctrlKey: modifiers.ctrlKey || modifiers.metaKey, metaKey: false }
    : modifiers;
};

type ToldKey = Pick<KeyEvent, "key" | "keyChar" | "modifiers">;

/**
 * A key as the client wants it. gpuix tells what a key writes here, and beside it the Latin
 * letter it has for shortcuts, but not where it is on the keyboard. So it is taken for the key
 * of a US keyboard, as the session's is, that writes the same; what no key there writes goes
 * as text, by the client's own rule.
 */
const pressOf = ({ key = "", keyChar, modifiers: told }: ToldKey): KeyPress | undefined => {
  const modifiers = modifiersOf(told);
  const named = NAMED[key];
  if (named !== undefined) {
    return { ...modifiers, code: named, key: named === "Space" ? " " : named };
  }
  // Option writes on a Mac, as Shift does.
  const isShortcut = modifiers.ctrlKey || modifiers.metaKey || (modifiers.altKey && !isMac);
  const written = isShortcut ? key : keyChar;
  const place = written === undefined ? undefined : (keyWriting(written) ?? keyWriting(key));
  if (written === undefined || place === undefined) {
    return undefined;
  }
  // Shift is left out of what is told of a key that writes something else with it.
  const shiftKey = modifiers.shiftKey || (place.shiftKey && written === key);
  return { ...modifiers, code: place.code, key: written, shiftKey };
};

/** A key that comes up while Command is held is not told of on a Mac: it is pressed at once. */
const isTapped = (press: KeyPress) => isMac && press.metaKey;

const pastes = (press: KeyPress) =>
  press.code === "KeyV" && (isMac ? press.metaKey : press.ctrlKey);

export interface SessionKeys {
  readonly down: (event: KeyEvent) => void;
  readonly up: (event: KeyEvent) => void;
  readonly blur: () => void;
}

export const makeSessionKeys = (session: Session): SessionKeys => {
  const { input } = session;
  /** The keys that are down, by the names gpuix gave them. */
  const held = new Map<string, KeyPress>();

  const letGo = () => {
    held.clear();
    input.releaseKeys();
  };

  return {
    down: (event) => {
      // Tab stays here, and Escape is the page's.
      event.preventDefault();
      const press = pressOf(event);
      if (press === undefined) {
        const { ctrl = false, cmd = false } = event.modifiers ?? {};
        if (event.keyChar !== undefined && !ctrl && !cmd) {
          input.text(event.keyChar);
        }
        return;
      }
      if (press.code === "Escape") {
        session.dismissMenu();
      }
      if (pastes(press)) {
        void session.paste();
        return;
      }
      if (isTapped(press)) {
        input.press(press.code, press);
        return;
      }
      input.hold(press);
      input.keyDown(press);
      held.set(event.key ?? "", press);
    },
    up: (event) => {
      const name = event.key ?? "";
      const press = held.get(name);
      if (press !== undefined) {
        held.delete(name);
        input.keyUp({ ...press, ...modifiersOf(event.modifiers) });
      }
      // Nothing tells of a modifier that is let go of by itself, nor of a key that has another
      // name by now, as after Shift was: with the last key all of them are.
      if (press === undefined || held.size === 0) {
        letGo();
      }
    },
    blur: letGo,
  };
};
