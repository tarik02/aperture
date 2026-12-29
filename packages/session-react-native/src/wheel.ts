/** The wheel, which React Native has no type for: only desktops tell of it. */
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
