import type { ApertureTheme } from "@aperture-browser/workbench-core";
import { createContext, type ReactNode, use, useMemo } from "react";
import { Platform, useColorScheme } from "react-native";
import { TOKENS } from "../gen/tokens.ts";
import type { Color } from "./color.ts";

export type Tokens = Readonly<Record<keyof typeof TOKENS.light, Color>>;

export interface Fonts {
  readonly sans: string | undefined;
  readonly mono: string;
}

export interface ThemeTokens {
  readonly light?: Partial<Tokens> | undefined;
  readonly dark?: Partial<Tokens> | undefined;
  /** How round a button is; the rest is as round in proportion. */
  readonly radius?: number | undefined;
  readonly fonts?: Partial<Fonts> | undefined;
}

export interface Radii {
  readonly sm: number;
  readonly md: number;
  readonly lg: number;
  readonly xl: number;
}

export interface Theme {
  readonly isDark: boolean;
  readonly colors: Tokens;
  readonly radii: Radii;
  readonly fonts: Fonts;
}

const RADIUS = 8;

const MONO = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, monospace",
});

const themeOf = (isDark: boolean, { light, dark, radius = RADIUS, fonts }: ThemeTokens): Theme => ({
  isDark,
  colors: isDark ? { ...TOKENS.dark, ...dark } : { ...TOKENS.light, ...light },
  radii: { sm: radius * 0.6, md: radius * 0.8, lg: radius, xl: radius * 1.4 },
  fonts: { sans: fonts?.sans, mono: fonts?.mono ?? MONO },
});

const ThemeContext = createContext<Theme>(themeOf(false, {}));

export const useTheme = (): Theme => use(ThemeContext);

const NONE: ThemeTokens = {};

export interface ThemeProviderProps {
  readonly theme?: ApertureTheme | undefined;
  readonly tokens?: ThemeTokens | undefined;
  readonly children?: ReactNode;
}

export function ThemeProvider({ theme = "system", tokens = NONE, children }: ThemeProviderProps) {
  const system = useColorScheme();
  const isDark = (theme === "system" ? system : theme) === "dark";
  const value = useMemo(() => themeOf(isDark, tokens), [isDark, tokens]);
  return <ThemeContext value={value}>{children}</ThemeContext>;
}
