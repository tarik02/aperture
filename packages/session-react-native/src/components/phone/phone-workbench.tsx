import {
  useBarPlace,
  useLease,
  useSessionSnapshot,
  useWatchedTarget,
} from "@aperture-browser/workbench-core";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useThumbSide } from "../../ui/side.ts";
import { useSurface } from "../../ui/surface.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { useFiles } from "../../workbench/files.ts";
import { BrowserViewport } from "../browser-viewport.tsx";
import { FilesSheet } from "../files/files-sheet.tsx";
import { KeptGallery } from "../kept/kept-gallery.tsx";
import { PageMenu } from "../page-menu.tsx";
import { CompactContext } from "../toolbar.tsx";
import { BarMark } from "./bar-mark.tsx";
import { FieldKeyboard } from "./field-keyboard.tsx";
import { PeopleSheet } from "./people-sheet.tsx";
import { PhoneBar } from "./phone-bar.tsx";
import { PhoneContext } from "./phone-context.ts";
import { TabSwitcher } from "./tab-switcher.tsx";

type Opened = "address" | "tabs" | "people" | "menu";

const RAIL_ROOM = 48;

export function PhoneWorkbench() {
  const { features, viewed, drawing } = useWorkbench();
  const { edges, covered } = useSurface();
  const side = useThumbSide();
  const { connection, fileRequests } = useSessionSnapshot();
  const watched = useWatchedTarget();
  const lease = useLease();
  const [opened, setOpened] = useState<Opened | undefined>(undefined);
  const files = useFiles();
  const change = (what: Opened) => (isOpen: boolean) =>
    setOpened((before) => (isOpen ? what : before === what ? undefined : before));

  // The page is laid out anew for a keyboard that types into it, and for no other.
  const [keepsSize, setKeepsSize] = useState(false);
  if (opened !== undefined && !keepsSize) {
    setKeepsSize(true);
  } else if (opened === undefined && keepsSize && covered === 0) {
    setKeepsSize(false);
  }

  const stands = side !== "bottom" && edges[side] >= RAIL_ROOM;
  const stays =
    stands ||
    opened !== undefined ||
    files.open ||
    viewed !== undefined ||
    drawing ||
    fileRequests.length > 0 ||
    lease.state === "asked-of-you" ||
    connection.state !== "open" ||
    watched === undefined;
  const [place, setPlace] = useBarPlace(stays);
  const phone = useMemo(
    () => ({
      hideBar: () => {
        setOpened(undefined);
        setPlace("away");
      },
      onMenu: change("menu"),
      files: { label: files.label, setOpen: files.setOpen },
    }),
    [setPlace, files.label, files.setOpen],
  );

  return (
    <PhoneContext value={phone}>
      <CompactContext value>
        <View
          style={[
            styles.phone,
            {
              paddingBottom: keepsSize ? edges.bottom : Math.max(covered, edges.bottom),
              paddingLeft: edges.left,
              paddingRight: edges.right,
              paddingTop: edges.top,
            },
          ]}
        >
          <BrowserViewport />
        </View>
        <PhoneBar
          isAway={place !== "shown"}
          isEditing={opened === "address"}
          side={side}
          stands={stands}
          onAway={() => setPlace("away")}
          onEdit={change("address")}
          onPeople={() => setOpened("people")}
          onTabs={() => setOpened("tabs")}
        />
        <BarMark
          isThere={place === "away"}
          side={side}
          onGone={() => setPlace("gone")}
          onShow={() => setPlace("shown")}
        />
        <FieldKeyboard
          isAboveBar={side === "bottom" && place === "shown"}
          isHidden={opened !== undefined || files.open || viewed !== undefined || drawing}
          onBrought={phone.hideBar}
        />
        {features.tabs ? (
          <TabSwitcher open={opened === "tabs"} onOpenChange={change("tabs")} />
        ) : null}
        {features.presence ? (
          <PeopleSheet open={opened === "people"} onOpenChange={change("people")} />
        ) : null}
        {features.files ? <FilesSheet files={files} /> : null}
        {features.pageMenu ? <PageMenu /> : null}
        <KeptGallery />
      </CompactContext>
    </PhoneContext>
  );
}

const styles = StyleSheet.create({ phone: { flex: 1 } });
