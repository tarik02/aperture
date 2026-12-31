import {
  type ApertureTheme,
  type LeaseItem,
  recordingRuns,
  useDrawToggle,
  useInputState,
  useLeaseItems,
  useReconnect,
  useSession,
  useTabSound,
  useWatchedTarget,
} from "@aperture-browser/workbench-core";
import { TOUCHED } from "../platform.ts";
import { useTheme } from "../theme/theme.tsx";
import { IconButton } from "../ui/button.tsx";
import type { IconName } from "../ui/icon.tsx";
import { MenuItem, type MenuChoice, MenuRadioGroup } from "../ui/menu/item.tsx";
import { MenuButton } from "../ui/menu/menu-button.tsx";
import { MenuSub } from "../ui/menu/menu-sub.tsx";
import { useClipboardActs } from "../workbench/clipboard.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { WorkbenchMenuSlot } from "../workbench/menu-slot.tsx";
import { CompactContext, useCompactToolbar, useCrowdedToolbar } from "./toolbar.tsx";

const PICTURE_WIDTH = 256;
const RECORDING_WIDTH = 288;

export function KeyboardAction() {
  const { gives } = useInputState();
  const { focusSession } = useWorkbench();
  return TOUCHED ? (
    <IconButton
      icon="keyboard"
      label="Type into the session"
      onPress={gives ? focusSession : undefined}
    />
  ) : null;
}

export function DrawAction() {
  const draw = useDrawToggle();
  return draw === undefined ? null : (
    <IconButton
      icon="pencil"
      label={draw.label}
      state={{ selected: draw.isDrawing }}
      variant={draw.isDrawing ? "secondary" : "ghost"}
      onPress={draw.toggle}
    />
  );
}

const useIsRecording = () => useWorkbench().recordings.recordings.some(recordingRuns);

export function RecordingAction() {
  const { features } = useWorkbench();
  const isCompact = useCompactToolbar();
  const isRecording = useIsRecording();
  if (!features.recordings || isCompact) {
    return null;
  }
  return (
    <MenuButton
      icon={isRecording ? "circleFilled" : "circle"}
      label={isRecording ? "Recording in progress" : "Recording"}
      variant={isRecording ? "destructive" : "ghost"}
      width={RECORDING_WIDTH}
    >
      <WorkbenchMenuSlot name="menu.recording" />
    </MenuButton>
  );
}

export function PictureAction() {
  return useCrowdedToolbar() ? null : (
    <MenuButton icon="monitor" label="Picture and viewport" width={PICTURE_WIDTH}>
      <WorkbenchMenuSlot name="menu.picture" />
    </MenuButton>
  );
}

export function BrowserMenuAction() {
  const isCompact = useCompactToolbar();
  return (
    <MenuButton icon="moreVertical" label="Browser menu" width={256}>
      {/* A menu is drawn outside of the toolbar, see `Portal`. */}
      <CompactContext value={isCompact}>
        <WorkbenchMenuSlot name="menu.browser" />
      </CompactContext>
    </MenuButton>
  );
}

export function NavigationItems() {
  const session = useSession();
  const { features } = useWorkbench();
  const { changes } = useInputState();
  const watched = useWatchedTarget();
  const goes = changes && watched !== undefined;
  if (!useCrowdedToolbar() || !features.navigation) {
    return null;
  }
  return (
    <>
      <MenuItem
        icon="arrowRight"
        title="Forward"
        onPress={goes && watched.goesForward ? () => session.go({ along: "forward" }) : undefined}
      />
      <MenuItem
        icon="refresh"
        title="Reload"
        onPress={goes ? () => session.go({ along: "reload" }) : undefined}
      />
    </>
  );
}

const LEASE_ICONS: Readonly<Record<LeaseItem["kind"], IconName>> = {
  "view-only": "eye",
  take: "hand",
  release: "undo",
  allow: "undo",
  keep: "hand",
  asked: "hourglass",
};

export function LeaseItems() {
  const { features } = useWorkbench();
  const items = useLeaseItems();
  return features.presence
    ? items.map(({ kind, label, act }) => (
        <MenuItem key={kind} icon={LEASE_ICONS[kind]} title={label} onPress={act} />
      ))
    : null;
}

export function CopyItem() {
  const { copy } = useClipboardActs();
  return copy === undefined ? null : (
    <MenuItem icon="copy" title="Copy from the session" onPress={copy.act} />
  );
}

export function PasteItem() {
  const { paste } = useClipboardActs();
  return paste === undefined ? null : (
    <MenuItem icon="clipboardPaste" title="Paste into the session" onPress={paste.act} />
  );
}

export function SelectAllItem() {
  const session = useSession();
  const { gives } = useInputState();
  return (
    <MenuItem
      icon="textSelect"
      title="Select all"
      onPress={gives ? () => session.selectAll() : undefined}
    />
  );
}

export function TypeItem() {
  const { gives } = useInputState();
  const { focusSession } = useWorkbench();
  return TOUCHED ? null : (
    <MenuItem
      icon="keyboard"
      title="Type into the session"
      onPress={gives ? focusSession : undefined}
    />
  );
}

export function MuteItem() {
  const { features } = useWorkbench();
  const watched = useWatchedTarget();
  const { muted, toggle } = useTabSound(watched);
  return features.sound ? (
    <MenuItem
      icon={muted ? "volume" : "volumeOff"}
      title={muted ? "Unmute the tab" : "Mute the tab"}
      onPress={watched === undefined ? undefined : toggle}
    />
  ) : null;
}

export function RecordingSubmenuItem() {
  const { colors } = useTheme();
  const { features } = useWorkbench();
  const isRecording = useIsRecording();
  if (!useCompactToolbar() || !features.recordings) {
    return null;
  }
  return (
    <MenuSub
      icon={isRecording ? "circleFilled" : "circle"}
      iconColor={isRecording ? colors.destructive : undefined}
      title="Recording"
      width={RECORDING_WIDTH}
    >
      <WorkbenchMenuSlot name="menu.recording" />
    </MenuSub>
  );
}

export function PictureSubmenuItem() {
  return useCrowdedToolbar() ? (
    <MenuSub icon="monitor" title="Picture and viewport" width={PICTURE_WIDTH}>
      <WorkbenchMenuSlot name="menu.picture" />
    </MenuSub>
  ) : null;
}

export function CopyUrlItem() {
  const watched = useWatchedTarget();
  const { copyText } = useClipboardActs();
  return (
    <MenuItem
      icon="link"
      title="Copy the tab's URL"
      onPress={watched === undefined ? undefined : () => copyText(watched.url, "URL copied")}
    />
  );
}

const THEMES: readonly MenuChoice<ApertureTheme>[] = [
  { value: "system", title: "As the system" },
  { value: "light", title: "Light" },
  { value: "dark", title: "Dark" },
];

export function AppearanceItem() {
  const { appearance } = useWorkbench();
  return appearance === undefined ? null : (
    <MenuSub icon="sunMoon" title="Appearance" width={176}>
      <MenuRadioGroup
        choices={THEMES}
        label="Appearance"
        value={appearance.theme}
        onChoose={appearance.onThemeChange}
      />
    </MenuSub>
  );
}

export function ReconnectItem() {
  const reconnect = useReconnect();
  return reconnect === undefined ? null : (
    <MenuItem icon="rotate" title="Reconnect" onPress={reconnect} />
  );
}
