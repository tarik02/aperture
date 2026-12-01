import { useCallback, useEffect, useRef, type RefObject } from "react";
import { Keyboard } from "lucide-react";
import { useDebouncedCallback } from "@aperture-browser/ui/hooks/use-debounced-callback";
import { useKeyboardUp } from "@aperture-browser/ui/keyboard-inset";
import { cn } from "@aperture-browser/ui/utils";
import { useInputState } from "../hooks/use-actions.ts";
import { useSessionSnapshot } from "../session.tsx";

/** How long after a tap on the picture a field that gets the focus got it by that tap. */
const FIELD_AFTER_TAP_MS = 1500;
/**
 * How long the page may have no field with the focus before the keyboard that came for one
 * goes: moving from one field to the next leaves none for a moment.
 */
const FIELD_LEFT_MS = 300;

/** The session's field that what is typed goes from, in the phone's workbench. */
export function sessionKeys(from: Element): HTMLTextAreaElement | null {
  const workbench =
    from.closest("[data-workbench-phone]") ??
    from.ownerDocument.querySelector("[data-workbench-phone]");
  return workbench?.querySelector<HTMLTextAreaElement>("[data-aperture-surface=keys]") ?? null;
}

/**
 * Brings up the phone's keyboard for the session, within a tap: a phone gives its keyboard
 * for nothing later. A field that has the focus already, as one given it outside a tap, is
 * left first: iOS brings up its keyboard only as a field gets the focus.
 */
export function bringKeyboard(keys: HTMLElement) {
  if (keys.ownerDocument.activeElement === keys) {
    keys.blur();
  }
  keys.focus({ preventScroll: true });
}

/**
 * When the picture was last tapped, for what holds the picture to be told of: a field of
 * the page that gets the focus right after got it by that tap.
 */
export function usePictureTaps() {
  const tapped = useRef(Number.NEGATIVE_INFINITY);
  const onPointerUpCapture = useCallback((event: React.PointerEvent) => {
    if (event.target instanceof Element && event.target.matches("[data-aperture-surface]")) {
      tapped.current = performance.now();
    }
  }, []);
  return { tapped, onPointerUpCapture };
}

/**
 * The keyboard for a field of the page: what the page tells has the focus, as a tap on
 * the picture into a field leaves it.
 *
 * A field that a tap gave the focus has the session's keys focused for it, which brings up
 * the keyboard where the phone allows that a moment after the tap. Where it does not, as
 * iOS does not, or where the field got the focus by itself, a button over the picture's
 * foot brings it up. A keyboard that came for a field goes once the page has none.
 */
export function FieldKeyboard({
  root,
  tapped,
  hidden,
  above,
  onBrought,
}: {
  /** What the picture and its keys are in. */
  root: RefObject<HTMLElement | null>;
  /** When the picture was last tapped, as `usePictureTaps` tells. */
  tapped: RefObject<number>;
  /** Something else of the workbench is used, and the button stays away. */
  hidden: boolean;
  /** The button stands above the bar across the picture's foot. */
  above: boolean;
  onBrought: () => void;
}) {
  const { typing } = useSessionSnapshot();
  const { gives } = useInputState();
  const up = useKeyboardUp();
  const forField = useRef(false);
  const keys = () =>
    root.current?.querySelector<HTMLTextAreaElement>("[data-aperture-surface=keys]") ?? null;
  const leave = useDebouncedCallback(() => {
    forField.current = false;
    const field = keys();
    if (field !== null && field.ownerDocument.activeElement === field) {
      field.blur();
    }
  }, FIELD_LEFT_MS);

  useEffect(() => {
    const field = root.current?.querySelector<HTMLElement>("[data-aperture-surface=keys]");
    if (field === null || field === undefined) {
      return undefined;
    }
    if (typing) {
      const byTap = performance.now() - tapped.current < FIELD_AFTER_TAP_MS;
      if (gives && byTap && field.ownerDocument.activeElement !== field) {
        field.focus({ preventScroll: true });
        forField.current = true;
      }
      return undefined;
    }
    if (forField.current) {
      leave();
    }
    return leave.cancel;
  }, [root, tapped, typing, gives, leave]);

  if (!typing || !gives || up || hidden) {
    return null;
  }
  return (
    <div
      className={cn(
        "aperture:pointer-events-none aperture:absolute aperture:inset-x-0 aperture:z-30 aperture:flex aperture:justify-center",
        above
          ? "aperture:bottom-[calc(4rem+max(0px,env(safe-area-inset-bottom)-var(--keyboard-inset,0px)))]"
          : "aperture:bottom-[calc(2rem+max(0px,env(safe-area-inset-bottom)-var(--keyboard-inset,0px)))]",
      )}
    >
      <button
        type="button"
        data-workbench-field-keyboard=""
        className="aperture:pointer-events-auto aperture:flex aperture:h-9 aperture:items-center aperture:gap-2 aperture:rounded-full aperture:bg-background/75 aperture:px-3.5 aperture:text-sm aperture:font-medium aperture:shadow-lg aperture:ring-1 aperture:ring-foreground/10 aperture:backdrop-blur-xl aperture:outline-none aperture:select-none aperture:focus-visible:ring-3 aperture:focus-visible:ring-ring/50 aperture:[&_svg]:size-4"
        // The session's keys keep the focus they have until the press brings them anew.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          const field = keys();
          if (field !== null) {
            bringKeyboard(field);
            forField.current = true;
            onBrought();
          }
        }}
      >
        <Keyboard />
        Keyboard
      </button>
    </div>
  );
}
