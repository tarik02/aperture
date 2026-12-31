import { useSessionSnapshot, WorkbenchSlot } from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { mix } from "../theme/color.ts";
import { SIZES } from "../theme/sizes.ts";
import { useTheme } from "../theme/theme.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { SessionPresence } from "./session-presence.tsx";
import { BrowserTabStrip } from "./tabs/browser-tab-strip.tsx";

export function WorkbenchTitlebar() {
  const { features } = useWorkbench();
  const { colors } = useTheme();
  const open = useSessionSnapshot().connection.state === "open";
  const color = mix(colors.background, colors.muted, 0.35);

  if (!features.tabs) {
    return null;
  }
  return (
    <View style={[styles.bar, { backgroundColor: color, borderBottomColor: colors.border }]}>
      <WorkbenchSlot name="titlebar.start" />
      <BrowserTabStrip color={color} />
      {/* Who was here when a connection closed is not who is here now. */}
      {features.presence && open ? <SessionPresence color={color} /> : null}
      <WorkbenchSlot name="titlebar.end" />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { borderBottomWidth: 1, flexDirection: "row", height: SIZES.titlebar },
});
