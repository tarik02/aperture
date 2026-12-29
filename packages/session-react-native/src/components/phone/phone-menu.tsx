import {
  recordingRuns,
  useDrawToggle,
  useInputState,
  useSession,
  useWatchedTarget,
} from "@aperture-browser/workbench-core";
import { use } from "react";
import { StyleSheet, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Icon, type IconName } from "../../ui/icon.tsx";
import { MenuItem } from "../../ui/menu/item.tsx";
import { useMenuRoot } from "../../ui/menu/level.ts";
import { MenuSub } from "../../ui/menu/menu-sub.tsx";
import { Press } from "../../ui/press.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { OFF, Text } from "../../ui/text.tsx";
import { useClipboardActs } from "../../workbench/clipboard.ts";
import { useWorkbench } from "../../workbench/context.tsx";
import { WorkbenchMenuSlot } from "../../workbench/menu-slot.tsx";
import {
  AppearanceItem,
  CopyItem,
  MuteItem,
  PasteItem,
  SelectAllItem,
} from "../toolbar-actions.tsx";
import { PhoneContext } from "./phone-context.ts";

export function PhoneQuickItems() {
  const session = useSession();
  const { features } = useWorkbench();
  const { changes } = useInputState();
  const { copyText } = useClipboardActs();
  const watched = useWatchedTarget();
  const { colors } = useTheme();
  const { edges } = useSurface();
  const goes = changes && watched !== undefined;
  return (
    <View
      style={[
        styles.quick,
        {
          backgroundColor: colors.popover,
          borderTopColor: fade(colors.foreground, 0.08),
          paddingBottom: edges.bottom + 8,
        },
      ]}
    >
      {features.navigation ? (
        <>
          <QuickItem
            icon="arrowRight"
            title="Forward"
            onPress={
              goes && watched.goesForward ? () => session.go({ along: "forward" }) : undefined
            }
          />
          <QuickItem
            icon="refresh"
            title="Reload"
            onPress={goes ? () => session.go({ along: "reload" }) : undefined}
          />
        </>
      ) : null}
      <QuickItem
        icon="link"
        title="Copy URL"
        onPress={watched === undefined ? undefined : () => copyText(watched.url, "URL copied")}
      />
      {features.tabs ? (
        <QuickItem
          icon="plus"
          title="New tab"
          onPress={changes ? () => session.newTab() : undefined}
        />
      ) : null}
    </View>
  );
}

function QuickItem({
  icon,
  title,
  onPress,
}: {
  readonly icon: IconName;
  readonly title: string;
  readonly onPress: (() => void) | undefined;
}) {
  const { colors, radii } = useTheme();
  const { close } = useMenuRoot();
  const isOff = onPress === undefined;
  return (
    <Press
      label={title}
      role="menuitem"
      style={({ isPressed }) => [
        styles.one,
        {
          backgroundColor: isPressed ? colors.accent : fade(colors.muted, 0.6),
          borderRadius: radii.xl,
        },
      ]}
      onPress={
        isOff
          ? undefined
          : () => {
              close();
              onPress();
            }
      }
    >
      <Icon
        name={icon}
        color={isOff ? fade(colors.foreground, OFF) : colors.foreground}
        size={20}
      />
      <Text isOff={isOff} lines={1} size="xs">
        {title}
      </Text>
    </Press>
  );
}

export function PhoneTypeItem() {
  const { gives } = useInputState();
  const { focusSession } = useWorkbench();
  const { hideBar } = use(PhoneContext);
  const type = () => {
    focusSession();
    hideBar();
  };
  return (
    <MenuItem icon="keyboard" title="Type into the session" onPress={gives ? type : undefined} />
  );
}

export function PhoneClipboardItem() {
  return (
    <MenuSub icon="clipboardList" title="Clipboard">
      <CopyItem />
      <PasteItem />
      <SelectAllItem />
    </MenuSub>
  );
}

export function PhoneDrawItem() {
  const draw = useDrawToggle();
  return draw === undefined ? null : (
    <MenuItem icon="pencil" title={draw.label} onPress={draw.toggle} />
  );
}

export function PhoneFilesItem() {
  const { features } = useWorkbench();
  const { files } = use(PhoneContext);
  return features.files && files !== undefined ? (
    <MenuItem icon="folderOpen" title={files.label} onPress={() => files.setOpen(true)} />
  ) : null;
}

export function PhoneRecordingItem() {
  const { colors } = useTheme();
  const { features, recordings } = useWorkbench();
  const isRecording = recordings.recordings.some(recordingRuns);
  return features.recordings ? (
    <MenuSub
      icon={isRecording ? "circleFilled" : "circle"}
      iconColor={isRecording ? colors.destructive : undefined}
      title="Recording"
    >
      <WorkbenchMenuSlot name="menu.recording" />
    </MenuSub>
  ) : null;
}

export function PhoneViewItem() {
  return (
    <MenuSub icon="eye" title="View">
      <MenuSub icon="monitor" title="Picture and viewport">
        <WorkbenchMenuSlot name="menu.picture" />
      </MenuSub>
      <MuteItem />
      <AppearanceItem />
    </MenuSub>
  );
}

const styles = StyleSheet.create({
  quick: { borderTopWidth: 1, flexDirection: "row", gap: 8, paddingHorizontal: 8, paddingTop: 8 },
  one: { flex: 1, flexDirection: "column", gap: 4, height: 60, justifyContent: "center" },
});
