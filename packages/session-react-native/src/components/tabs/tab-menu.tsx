import { useTabActs, useTabSound, type WorkbenchSlotProps } from "@aperture-browser/workbench-core";
import { MenuItem } from "../../ui/menu/item.tsx";
import { useClipboardActs } from "../../workbench/clipboard.ts";
import { useWorkbench } from "../../workbench/context.tsx";

export function TabReloadItem({ target }: WorkbenchSlotProps) {
  return <MenuItem title="Reload" onPress={useTabActs(target).reload} />;
}

export function TabDuplicateItem({ target }: WorkbenchSlotProps) {
  return <MenuItem title="Duplicate" onPress={useTabActs(target).duplicate} />;
}

export function TabCopyUrlItem({ target }: WorkbenchSlotProps) {
  const { copyText } = useClipboardActs();
  return (
    <MenuItem
      title="Copy URL"
      onPress={() => copyText(target?.url || "about:blank", "URL copied")}
    />
  );
}

export function TabMuteItem({ target }: WorkbenchSlotProps) {
  const { features } = useWorkbench();
  const { muted, toggle } = useTabSound(target);
  return features.sound ? <MenuItem title={muted ? "Unmute" : "Mute"} onPress={toggle} /> : null;
}

export function TabCloseItem({ target }: WorkbenchSlotProps) {
  return <MenuItem title="Close" onPress={useTabActs(target).close} />;
}

export function TabCloseOthersItem({ target }: WorkbenchSlotProps) {
  return <MenuItem title="Close other tabs" onPress={useTabActs(target).closeOthers} />;
}

export function TabCloseRightItem({ target }: WorkbenchSlotProps) {
  return <MenuItem title="Close tabs to the right" onPress={useTabActs(target).closeAfter} />;
}
