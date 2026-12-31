import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";
import type {
  FingerPhase,
  FingerPlace,
  HardKey,
  HeldModifiers,
  MouseButton,
  TurnedBy,
} from "./acts.ts";

export * from "#nitro/InputView";

/**
 * Tells of all that a person does over it, which the recognizers of the renderer do not:
 * each finger by itself, a mouse, and the keyboards. It shows nothing.
 */
@iOS({ language: "swift", implementation: { className: "HybridInputView" } })
@Android({ language: "kotlin", implementation: { className: "HybridInputView" } })
export declare class InputView extends View {
  public constructor();
  setOnFinger(listener: ((phase: FingerPhase, finger: FingerPlace) => void) | undefined): void;
  /** Where a pointer is that needs no finger down. */
  setOnMove(listener: ((x: number, y: number) => void) | undefined): void;
  setOnLeave(listener: (() => void) | undefined): void;
  setOnButton(
    listener:
      | ((
          button: MouseButton,
          isPressed: boolean,
          x: number,
          y: number,
          modifiers: HeldModifiers,
        ) => void)
      | undefined,
  ): void;
  setOnWheel(
    listener:
      | ((
          x: number,
          y: number,
          byX: number,
          byY: number,
          unit: TurnedBy,
          modifiers: HeldModifiers,
        ) => void)
      | undefined,
  ): void;
  /** Tells whether the key was taken; the system goes on with one that was not. */
  setOnKey(listener: ((key: HardKey, isDown: boolean) => boolean) | undefined): void;
  /** What the field that the keyboard writes into holds, whenever a person changed it. */
  setOnWritten(listener: ((text: string) => void) | undefined): void;
  /** Keys go elsewhere from now on. */
  setOnBlur(listener: (() => void) | undefined): void;
  /** Puts this into the field, and the caret behind it. */
  setWritten(text: string): void;
  /** Brings up the keyboard of the screen. The keys of another come here since it was pressed. */
  showKeyboard(): void;
  hideKeyboard(): void;
}
