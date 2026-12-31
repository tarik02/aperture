import { useState } from "react";
import { type Insets, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { NarrowLayout, WideLayout } from "./browser/layouts.tsx";
import { Connecting } from "./browser/notices.tsx";
import { useColors } from "./browser/theme.ts";
import { useCovered } from "./covered.ts";
import { type KeptSessionOptions, useKeptSession } from "./hooks.ts";

export interface SessionBrowserProps extends KeptSessionOptions {
  readonly style?: StyleProp<ViewStyle>;
  /**
   * What the system has over the browser's edges, such as `useSafeAreaInsets` of
   * `react-native-safe-area-context` tells it: the browser is drawn up to there, with nothing
   * to press below it. None where the app keeps clear of the edges itself.
   */
  readonly insets?: Insets | undefined;
}

/** Below this width there is no room for a row of tabs. */
const NARROW = 600;

/**
 * A session as a small browser: its tabs, the address, and the picture. It shows how the
 * parts of this package go together, for an app that draws its own around them. It is laid
 * out by the room it is given: as on a phone, or as in a window.
 */
export function SessionBrowser({ style, insets, ...options }: SessionBrowserProps) {
  const { platform } = options;
  const colors = useColors();
  const kept = useKeptSession(options);
  const { view: browser, covered, measure } = useCovered();
  const [width, setWidth] = useState<number | undefined>(undefined);
  // A phone on its side is wide, and has no height to spare for two bars.
  const isNarrow = platform.phone || (width !== undefined && width < NARROW);
  const Layout = isNarrow ? NarrowLayout : WideLayout;
  const { top = 0, right = 0, bottom = 0, left = 0 } = insets ?? {};

  return (
    <View
      ref={browser}
      style={[styles.browser, { backgroundColor: colors.back }, style]}
      onLayout={({ nativeEvent }) => {
        setWidth(nativeEvent.layout.width);
        measure();
      }}
    >
      {kept.session === undefined ? (
        <View style={styles.beginning}>
          <Connecting kept={kept} />
        </View>
      ) : (
        <Layout
          kept={kept}
          session={kept.session}
          platform={platform}
          edges={{ top, right, bottom, left }}
          covered={covered}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // What is over the page, such as a sheet, stays within the browser.
  browser: { flex: 1, overflow: "hidden" },
  beginning: { alignItems: "center", flex: 1, justifyContent: "center", padding: 16 },
});
