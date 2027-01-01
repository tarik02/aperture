import type { Session } from "@aperture-browser/session-client";
import type { FingerPhase, FingerPlace } from "./native/acts.ts";
import type { InputView } from "./native/InputView.nitro.ts";

const TAP_SLOP = 10;
const LONG_PRESS_MS = 500;
const FIELD_AFTER_TAP_MS = 1500;
const FIELD_LEFT_MS = 300;

/** A field may stay focused when the person dismisses the keyboard. Another tap brings it back. */
export const fieldKeyboard = (view: InputView, session: Session, resetWriting: () => void) => {
  const down = new Set<number>();
  let began: FingerPlace | undefined;
  let tapped = Number.NEGATIVE_INFINITY;
  let typing = session.getSnapshot().typing;
  let forField = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const show = () => {
    forField = true;
    view.showKeyboard();
  };
  const unsubscribe = session.subscribe(() => {
    const next = session.getSnapshot().typing;
    if (typing === next) {
      return;
    }
    typing = next;
    clearTimeout(timer);
    if (typing) {
      if (performance.now() - tapped < FIELD_AFTER_TAP_MS) {
        show();
      }
    } else if (forField) {
      // Between one field and the next there is none for a moment.
      timer = setTimeout(() => {
        forField = false;
        view.hideKeyboard();
      }, FIELD_LEFT_MS);
    }
  });

  return {
    finger(phase: FingerPhase, finger: FingerPlace) {
      if (phase === "down") {
        down.add(finger.id);
        began = down.size === 1 ? finger : undefined;
        tapped = Number.NEGATIVE_INFINITY;
        if (typing) {
          clearTimeout(timer);
        }
        return;
      }
      if (phase !== "move") {
        down.delete(finger.id);
      }
      if (
        !began ||
        phase === "cancel" ||
        finger.time - began.time >= LONG_PRESS_MS ||
        Math.hypot(finger.x - began.x, finger.y - began.y) > TAP_SLOP
      ) {
        began = undefined;
        return;
      }
      if (phase === "up") {
        began = undefined;
        tapped = performance.now();
        resetWriting();
        if (typing) {
          // Give the page a turn to blur the field if the tap was elsewhere.
          timer = setTimeout(show, FIELD_LEFT_MS);
        }
      }
    },
    close() {
      unsubscribe();
      clearTimeout(timer);
      if (forField) {
        view.hideKeyboard();
      }
    },
  };
};
