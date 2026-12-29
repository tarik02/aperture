import { createContext } from "react";

/**
 * Takes the keyboard from what was pressed. A desktop gives it to that, and leaves it with
 * nobody once that goes away.
 */
export const PressedContext = createContext<(() => void) | undefined>(undefined);
