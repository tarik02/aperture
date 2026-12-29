import {
  groupContributions,
  type SlotProps,
  useWorkbenchState,
} from "@aperture-browser/workbench-core";
import { MenuGroups } from "../ui/menu/groups.tsx";

export function WorkbenchMenuSlot({ name, ...props }: SlotProps) {
  const { contributions } = useWorkbenchState();
  return (
    <MenuGroups
      groups={groupContributions(contributions, name).map(([group, items]) => ({
        name: group,
        items: items.map((one) => <one.component key={one.id} {...props} />),
      }))}
    />
  );
}
