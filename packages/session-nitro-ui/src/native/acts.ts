export type FingerPhase = "down" | "move" | "up" | "cancel";

export interface FingerPlace {
  /** Tells the fingers that are down at once apart. */
  id: number;
  x: number;
  y: number;
  /** In milliseconds, on the system's clock. */
  time: number;
}

export type MouseButton = "left" | "middle" | "right" | "back" | "forward";

export interface HeldModifiers {
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export type TurnedBy = "pixels" | "lines";

/** A key of a keyboard that is a thing of its own, named as `KeyboardEvent` names it. */
export interface HardKey {
  code: string;
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}
