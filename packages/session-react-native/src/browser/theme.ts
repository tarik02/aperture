import { createContext } from "react";
import { useColorScheme } from "react-native";
import { TOUCHED } from "../platform.ts";

/** The colors of Aperture's workbench. */
const LIGHT = {
  back: "#ffffff",
  raised: "#ffffff",
  fill: "#f5f5f5",
  pressed: "#e5e5e5",
  text: "#0a0a0a",
  faint: "#737373",
  /** What cannot be pressed now. */
  off: "#bdbdbd",
  line: "#e5e5e5",
  strong: "#171717",
  onStrong: "#fafafa",
  shade: "rgba(0, 0, 0, 0.35)",
};
const DARK: Colors = {
  back: "#0a0a0a",
  raised: "#171717",
  fill: "#262626",
  pressed: "#404040",
  text: "#fafafa",
  faint: "#a1a1a1",
  off: "#595959",
  line: "#2e2e2e",
  strong: "#e5e5e5",
  onStrong: "#171717",
  shade: "rgba(0, 0, 0, 0.6)",
};

export type Colors = typeof LIGHT;

export const useColors = (): Colors => (useColorScheme() === "dark" ? DARK : LIGHT);

/** What the system has over each edge of the browser, such as the bar that goes home. */
export interface Edges {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const EdgesContext = createContext<Edges>({ top: 0, right: 0, bottom: 0, left: 0 });

/** What is pressed is as large as a finger needs it, or as a pointer does. */
export const SIZES = TOUCHED
  ? { button: 44, icon: 22, row: 48, text: 16, small: 13 }
  : { button: 32, icon: 18, row: 32, text: 13, small: 12 };
