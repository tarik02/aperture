import { ContextMenuItem } from "@aperture-browser/ui/components/context-menu";
import {
  useSession,
  useTabActs,
  useTabSound,
  type WorkbenchSlotProps,
} from "@aperture-browser/workbench-core";
import { copyTextHere } from "../notices.ts";
import { useTabsOnSide } from "../tabs-placement.ts";
import { useWorkbench } from "../workbench/context.tsx";

export function TabReloadItem({ target }: WorkbenchSlotProps) {
  const { reload } = useTabActs(target);
  return (
    <ContextMenuItem disabled={reload === undefined} onClick={reload}>
      Reload
    </ContextMenuItem>
  );
}

export function TabDuplicateItem({ target }: WorkbenchSlotProps) {
  const { duplicate } = useTabActs(target);
  return (
    <ContextMenuItem disabled={duplicate === undefined} onClick={duplicate}>
      Duplicate
    </ContextMenuItem>
  );
}

export function TabCopyUrlItem({ target }: WorkbenchSlotProps) {
  const session = useSession();
  return (
    <ContextMenuItem
      onClick={() => copyTextHere(session, target?.url || "about:blank", "URL copied")}
    >
      Copy URL
    </ContextMenuItem>
  );
}

/** Mutes the tab for this client, or lets it be heard again. */
export function TabMuteItem({ target }: WorkbenchSlotProps) {
  const { features } = useWorkbench();
  const sound = useTabSound(target);

  if (!features.sound) {
    return null;
  }
  return (
    <ContextMenuItem onClick={sound.toggle}>{sound.muted ? "Unmute" : "Mute"}</ContextMenuItem>
  );
}

export function TabCloseItem({ target }: WorkbenchSlotProps) {
  const { close } = useTabActs(target);
  return (
    <ContextMenuItem disabled={close === undefined} onClick={close}>
      Close
    </ContextMenuItem>
  );
}

export function TabCloseOthersItem({ target }: WorkbenchSlotProps) {
  const { closeOthers } = useTabActs(target);
  return (
    <ContextMenuItem disabled={closeOthers === undefined} onClick={closeOthers}>
      Close other tabs
    </ContextMenuItem>
  );
}

export function TabCloseRightItem({ target }: WorkbenchSlotProps) {
  const { closeAfter } = useTabActs(target);
  const side = useTabsOnSide();
  return (
    <ContextMenuItem disabled={closeAfter === undefined} onClick={closeAfter}>
      {side ? "Close tabs below" : "Close tabs to the right"}
    </ContextMenuItem>
  );
}
