import {
  useInputState,
  useSession,
  useSessionSnapshot,
  useWatchedTarget,
  WorkbenchSlot,
} from "@aperture-browser/workbench-core";
import { createContext, type ReactNode, use, useState } from "react";
import { StyleSheet, View } from "react-native";
import { TOUCHED } from "../platform.ts";
import { SIZES } from "../theme/sizes.ts";
import { useTheme } from "../theme/theme.tsx";
import { IconButton } from "../ui/button.tsx";
import { Spinner } from "../ui/spinner.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { AddressBar } from "./address-bar.tsx";
import { SessionPresence } from "./session-presence.tsx";

export const CompactContext = createContext(false);

export const useCompactToolbar = (): boolean => use(CompactContext);

export const useCrowdedToolbar = (): boolean => TOUCHED && useCompactToolbar();

const COMPACT_BELOW = 520;

export function WorkbenchToolbar({ children }: { readonly children?: ReactNode }) {
  const [width, setWidth] = useState(0);
  const { colors } = useTheme();
  const { features, contributions } = useWorkbench();
  const { state } = useSessionSnapshot().connection;
  const isAlone = !features.tabs;
  const shows =
    children !== undefined ||
    features.navigation ||
    features.addressBar ||
    features.menus ||
    (isAlone && features.presence) ||
    contributions.some(
      ({ slot }) => slot.startsWith("toolbar.") || (isAlone && slot.startsWith("titlebar.")),
    );

  if (!shows) {
    return null;
  }
  return (
    <CompactContext value={width > 0 && width < COMPACT_BELOW}>
      <View
        accessibilityRole="toolbar"
        style={[
          styles.bar,
          { backgroundColor: colors.background, borderBottomColor: colors.border },
        ]}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        {children ?? (
          <>
            {isAlone ? <WorkbenchSlot name="titlebar.start" /> : null}
            <WorkbenchSlot name="toolbar.start" />
            {features.navigation ? <NavigationButtons /> : null}
            {features.addressBar ? <AddressBar /> : <View style={styles.rest} />}
            {state === "connecting" ? <Spinner color={colors.mutedForeground} /> : null}
            <WorkbenchSlot name="toolbar.end" />
            {isAlone && features.presence && state === "open" ? (
              <SessionPresence color={colors.background} />
            ) : null}
            {isAlone ? <WorkbenchSlot name="titlebar.end" /> : null}
            {features.menus ? <ToolbarActions /> : null}
          </>
        )}
      </View>
    </CompactContext>
  );
}

export function NavigationButtons() {
  const session = useSession();
  const { changes } = useInputState();
  const watched = useWatchedTarget();
  const isCrowded = useCrowdedToolbar();
  const go = (along: "back" | "forward" | "reload", can: boolean) =>
    changes && can ? () => session.go({ along }) : undefined;

  return (
    <View style={styles.group}>
      <IconButton icon="arrowLeft" label="Back" onPress={go("back", watched?.goesBack === true)} />
      {isCrowded ? null : (
        <>
          <IconButton
            icon="arrowRight"
            label="Forward"
            onPress={go("forward", watched?.goesForward === true)}
          />
          <IconButton icon="refresh" label="Reload" onPress={go("reload", watched !== undefined)} />
        </>
      )}
    </View>
  );
}

export function ToolbarActions() {
  return (
    <View style={styles.group}>
      <WorkbenchSlot name="toolbar.actions" />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: "center",
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 4,
    height: SIZES.toolbar,
    paddingHorizontal: 6,
  },
  rest: { flex: 1 },
  group: { alignItems: "center", flexDirection: "row", gap: 2 },
});
