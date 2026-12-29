import type { Snapshot } from "@aperture-browser/session-client";
import { useInputState, useSession, useSessionSnapshot } from "@aperture-browser/workbench-core";
import { createContext, use, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { TOUCHED } from "../platform.ts";
import { MenuItem } from "../ui/menu/item.tsx";
import { Menu, type MenuState } from "../ui/menu/menu.tsx";
import { useSurface } from "../ui/surface.tsx";
import { Text } from "../ui/text.tsx";
import { useClipboardActs } from "../workbench/clipboard.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { WorkbenchMenuSlot } from "../workbench/menu-slot.tsx";

type PageMenuAsked = NonNullable<Snapshot["menu"]>;

/** What the menu was asked for on, which the session forgets as the menu closes. */
const AskedContext = createContext<PageMenuAsked | undefined>(undefined);

export function PageMenu() {
  const session = useSession();
  const { menu } = useSessionSnapshot();
  const { stageRef } = useWorkbench();
  const { locate } = useSurface();
  const [anchor, setAnchor] = useState<MenuState["anchor"]>(undefined);
  const [last, setLast] = useState<PageMenuAsked | undefined>(menu);
  if (menu !== undefined && menu !== last) {
    setLast(menu);
  }

  useEffect(() => {
    if (menu === undefined) {
      setAnchor(undefined);
      return;
    }
    locate(stageRef.current, (stage) =>
      setAnchor({ x: stage.x + menu.x, y: stage.y + menu.y, width: 0, height: 0 }),
    );
  }, [menu, locate, stageRef]);

  const about = last?.link ?? last?.image ?? last?.text;
  return (
    <Menu
      anchor={anchor}
      gap={0}
      head={
        about === undefined ? undefined : (
          <View style={styles.about}>
            <Text lines={2} size="xs" tone="mutedForeground">
              {about}
            </Text>
          </View>
        )
      }
      label="What is under the pointer"
      placement="bottom-start"
      onClose={() => session.dismissMenu()}
    >
      <AskedContext value={last}>
        <WorkbenchMenuSlot name="menu.page" />
      </AskedContext>
    </Menu>
  );
}

export function PageLinkItems() {
  const session = useSession();
  const { selected } = useSessionSnapshot();
  const menu = use(AskedContext);
  const { features } = useWorkbench();
  const { copyText } = useClipboardActs();
  const link = menu?.link;
  if (link === undefined) {
    return null;
  }
  return (
    <>
      {features.tabs ? (
        <MenuItem
          icon="externalLink"
          title="Open link in new tab"
          onPress={() => session.go({ url: link }, { newTab: true, after: selected })}
        />
      ) : null}
      <MenuItem
        icon="link"
        title="Copy link address"
        onPress={() => copyText(link, "Link copied")}
      />
    </>
  );
}

export function PagePictureItems() {
  const session = useSession();
  const { selected } = useSessionSnapshot();
  const menu = use(AskedContext);
  const { features } = useWorkbench();
  const { copy, copyText } = useClipboardActs();
  const image = menu?.image;
  if (image === undefined) {
    return null;
  }
  return (
    <>
      {features.tabs ? (
        <MenuItem
          icon="externalLink"
          title="Open picture in new tab"
          onPress={() => session.go({ url: image }, { newTab: true, after: selected })}
        />
      ) : null}
      {copy === undefined ? null : (
        <MenuItem icon="image" title="Copy picture" onPress={() => session.copyPicture(image)} />
      )}
      <MenuItem
        icon="link"
        title="Copy picture address"
        onPress={() => copyText(image, "Picture address copied")}
      />
    </>
  );
}

export function PageKeyboardItem() {
  const menu = use(AskedContext);
  const { gives } = useInputState();
  const { focusSession } = useWorkbench();
  return TOUCHED && gives ? (
    <MenuItem
      icon="keyboard"
      title={menu?.editable === true ? "Type here" : "Type into the session"}
      onPress={focusSession}
    />
  ) : null;
}

export function PageTextItems() {
  const session = useSession();
  const menu = use(AskedContext);
  const { copy, paste } = useClipboardActs();
  return (
    <>
      {menu?.text === undefined || copy === undefined ? null : (
        <MenuItem icon="copy" title="Copy" onPress={copy.act} />
      )}
      {menu?.editable === true ? (
        <>
          {paste === undefined ? null : (
            <MenuItem icon="clipboardPaste" title="Paste" onPress={paste.act} />
          )}
          <MenuItem icon="textSelect" title="Select all" onPress={() => session.selectAll()} />
        </>
      ) : null}
    </>
  );
}

export function PageNavigationItems() {
  const session = useSession();
  return (
    <>
      <MenuItem icon="arrowLeft" title="Back" onPress={() => session.go({ along: "back" })} />
      <MenuItem
        icon="arrowRight"
        title="Forward"
        onPress={() => session.go({ along: "forward" })}
      />
      <MenuItem icon="refresh" title="Reload" onPress={() => session.go({ along: "reload" })} />
    </>
  );
}

const styles = StyleSheet.create({
  about: { paddingBottom: 8, paddingHorizontal: 20 },
});
