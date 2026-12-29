import type { ApertureTheme } from "@aperture-browser/workbench-core";
import { createContext, type ReactNode, use, useMemo } from "react";
import type { Insets } from "react-native";
import { ThemeProvider, type ThemeTokens } from "./theme/theme.tsx";
import { MotionProvider } from "./ui/motion.tsx";
import { type Edges, NO_EDGES } from "./ui/surface.tsx";

export interface ApertureUIRootProps {
  readonly theme?: ApertureTheme | undefined;
  readonly tokens?: ThemeTokens | undefined;
  /**
   * What the system has over the workbench's edges, such as `useSafeAreaInsets` of
   * `react-native-safe-area-context` tells it: the workbench is drawn up to there, with
   * nothing to press below it. None where the app keeps clear of the edges itself.
   */
  readonly insets?: Insets | undefined;
  readonly children?: ReactNode;
}

const EdgesContext = createContext<Edges>(NO_EDGES);

export const useEdges = (): Edges => use(EdgesContext);

export function ApertureUIRoot({ theme, tokens, insets, children }: ApertureUIRootProps) {
  const { top = 0, right = 0, bottom = 0, left = 0 } = insets ?? {};
  const edges = useMemo(() => ({ top, right, bottom, left }), [top, right, bottom, left]);
  return (
    <ThemeProvider theme={theme} tokens={tokens}>
      <MotionProvider>
        <EdgesContext value={edges}>{children}</EdgesContext>
      </MotionProvider>
    </ThemeProvider>
  );
}
