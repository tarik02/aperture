import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Keyboard, type View } from "react-native";
import { TOUCHED } from "./platform.ts";

/**
 * How much of a view the keyboard on the screen covers, from below. Wherever the view is in
 * its app, which `KeyboardAvoidingView` has to be told, and whether or not the system made
 * the window smaller for the keyboard, as Android did before apps reached its edges.
 */
export const useCovered = () => {
  const view = useRef<ComponentRef<typeof View>>(null);
  const [covered, setCovered] = useState(0);

  const measure = () => {
    const keyboard = TOUCHED ? Keyboard.metrics() : null;
    if (!keyboard) {
      setCovered(0);
      return;
    }
    view.current?.measureInWindow((_x, y, _width, height) =>
      setCovered(Math.max(y + height - keyboard.screenY, 0)),
    );
  };

  useEffect(() => {
    const listening = [
      Keyboard.addListener("keyboardDidShow", measure),
      Keyboard.addListener("keyboardDidHide", measure),
    ];
    return () => {
      for (const one of listening) {
        one.remove();
      }
    };
  }, []);

  return { view, covered, measure };
};
