import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSurface } from "../../ui/surface.tsx";
import { useLayout } from "../../workbench/layout.ts";
import { useWorkbench } from "../../workbench/context.tsx";
import { BrowserViewport } from "../browser-viewport.tsx";
import { PageMenu } from "../page-menu.tsx";
import { CompactContext } from "../toolbar.tsx";
import { PeopleSheet } from "./people-sheet.tsx";
import { PhoneBar } from "./phone-bar.tsx";
import { TabSwitcher } from "./tab-switcher.tsx";

type Opened = "address" | "tabs" | "people";

export function PhoneWorkbench() {
  const { features } = useWorkbench();
  const { covered } = useLayout();
  const { edges } = useSurface();
  const [opened, setOpened] = useState<Opened | undefined>(undefined);
  const change = (what: Opened) => (isOpen: boolean) => setOpened(isOpen ? what : undefined);
  const isEditing = opened === "address";
  const isTyping = covered > 0 && !isEditing;

  return (
    <CompactContext value>
      <View
        style={[styles.phone, { paddingBottom: isTyping ? covered : 0, paddingTop: edges.top }]}
      >
        <BrowserViewport style={{ marginLeft: edges.left, marginRight: edges.right }} />
        {isTyping ? null : (
          // Over the page, which keeps its size while the address is typed.
          <View
            style={{
              transform: [{ translateY: isEditing ? -Math.max(covered - edges.bottom, 0) : 0 }],
            }}
          >
            <PhoneBar
              isEditing={isEditing}
              onEdit={change("address")}
              onPeople={() => setOpened("people")}
              onTabs={() => setOpened("tabs")}
            />
          </View>
        )}
      </View>
      {features.tabs ? (
        <TabSwitcher open={opened === "tabs"} onOpenChange={change("tabs")} />
      ) : null}
      {features.presence ? (
        <PeopleSheet open={opened === "people"} onOpenChange={change("people")} />
      ) : null}
      {features.pageMenu ? <PageMenu /> : null}
    </CompactContext>
  );
}

const styles = StyleSheet.create({ phone: { flex: 1 } });
