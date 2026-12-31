export interface WheelEvent {
  readonly nativeEvent: {
    readonly offsetX: number;
    readonly offsetY: number;
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaMode: number;
    readonly isPinch: boolean;
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
  };
}

/** A notch of a mouse is three lines, and as much as 120 pixels of a trackpad. */
const LINE_PIXELS = 40;

export const wheelPixels = ({ nativeEvent: { deltaX, deltaY, deltaMode } }: WheelEvent) => {
  const each = deltaMode === 0 ? 1 : LINE_PIXELS;
  return { x: deltaX * each, y: deltaY * each };
};
