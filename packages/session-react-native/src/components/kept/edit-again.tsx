import type { Recording } from "@aperture-browser/session-client";
import { useEditAgain } from "@aperture-browser/workbench-core";
import { IconButton } from "../../ui/button.tsx";
import { MenuItem, MenuLabel, MenuSeparator } from "../../ui/menu/item.tsx";
import { MenuButton } from "../../ui/menu/menu-button.tsx";
import { EditSettingsItems } from "../recording-menu.tsx";
import { barButton } from "./bars.tsx";

export function EditAgain({
  recording,
  onOpenChange,
}: {
  readonly recording: Recording;
  readonly onOpenChange: (isOpen: boolean) => void;
}) {
  const again = useEditAgain(recording);
  if (again === undefined) {
    return null;
  }
  const { settings, choose, isMaking, make } = again;
  if (make === undefined) {
    return (
      <IconButton
        {...barButton}
        icon="scissors"
        label={isMaking ? "The edit is being made" : "Edit again…"}
        onPress={undefined}
      />
    );
  }
  return (
    <MenuButton
      {...barButton}
      icon="scissors"
      label="Edit again…"
      placement="top-end"
      width={256}
      onOpenChange={onOpenChange}
    >
      <MenuLabel title="Edit again" />
      <EditSettingsItems settings={settings} onChange={choose} />
      <MenuSeparator />
      <MenuItem icon="scissors" title="Make the edit" onPress={make} />
    </MenuButton>
  );
}
