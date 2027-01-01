import type { Session } from "@aperture-browser/session-client";
import { fieldKeyboard } from "./field-keyboard.ts";
import type { HardKey } from "./native/acts.ts";
import type { InputView } from "./native/InputView.nitro.ts";
import { makeWriting } from "./written.ts";

const pastes = ({ code, ctrlKey, metaKey }: HardKey) => code === "KeyV" && (ctrlKey || metaKey);

/** Tells the session what a person does over the view, until what it gives is called. */
export const wireInput = (view: InputView, session: Session): (() => void) => {
  const { input } = session;
  const writing = makeWriting((text) => view.setWritten(text), input);

  const keyboard = fieldKeyboard(view, session, writing.rest);
  view.setOnFinger((phase, finger) => {
    keyboard.finger(phase, finger);
    input.finger(phase, finger);
  });
  view.setOnMove((x, y) => input.move({ x, y }));
  view.setOnLeave(input.leave);
  view.setOnButton((button, isPressed, x, y, modifiers) =>
    input.button({ x, y }, button, isPressed, modifiers),
  );
  view.setOnWheel((x, y, byX, byY, unit, modifiers) =>
    input.wheel({ x, y }, { x: byX, y: byY }, unit, modifiers),
  );
  view.setOnWritten(writing.changed);
  view.setOnKey((key, isDown) => {
    if (!isDown) {
      input.keyUp(key);
      return true;
    }
    if (pastes(key)) {
      void session.paste();
      return true;
    }
    const isTaken = input.keyDown(key);
    if (isTaken) {
      writing.rest();
    }
    return isTaken;
  });
  view.setOnBlur(() => {
    input.releaseKeys();
    writing.rest();
  });

  return () => {
    keyboard.close();
    view.setOnFinger(undefined);
    view.setOnMove(undefined);
    view.setOnLeave(undefined);
    view.setOnButton(undefined);
    view.setOnWheel(undefined);
    view.setOnWritten(undefined);
    view.setOnKey(undefined);
    view.setOnBlur(undefined);
  };
};
