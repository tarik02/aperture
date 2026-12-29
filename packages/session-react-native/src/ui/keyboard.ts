import {
  createContext,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
} from "react";
import { TOUCHED } from "../platform.ts";
import type { ViewRef } from "./surface.tsx";

/** Gives the keyboard to who has it otherwise: the session, or the menu that something is in. */
export const KeyboardContext = createContext<() => void>(() => undefined);

/** For what may have the keyboard as it goes away: a desktop leaves it with nobody then, and hears no shortcut. */
export function useKeyboardGivenBack() {
  const giveBack = use(KeyboardContext);
  const has = useRef(false);
  const goes = useEffectEvent(() => {
    if (!TOUCHED && has.current) {
      giveBack();
    }
  });
  useEffect(() => () => goes(), []);
  return {
    got: () => {
      has.current = true;
    },
    lost: () => {
      has.current = false;
    },
  };
}

export function useKeyboardOf(layer: RefObject<ViewRef | null>, isShown: boolean) {
  const giveBack = use(KeyboardContext);
  const take = useCallback(() => layer.current?.focus(), [layer]);
  useEffect(() => {
    if (TOUCHED || !isShown) {
      return undefined;
    }
    take();
    return giveBack;
  }, [take, giveBack, isShown]);
  return take;
}
