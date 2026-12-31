import {
  groupContributions,
  type WorkbenchSlotName,
  type WorkbenchSlotProps,
} from "./contributions.ts";
import { useWorkbenchState } from "./workbench.tsx";

export interface SlotProps extends WorkbenchSlotProps {
  readonly name: WorkbenchSlotName;
}

/** What is contributed to a slot, one after the other. */
export function WorkbenchSlot({ name, ...props }: SlotProps) {
  const { contributions } = useWorkbenchState();
  return groupContributions(contributions, name).flatMap(([, group]) =>
    group.map((one) => <one.component key={one.id} {...props} />),
  );
}
