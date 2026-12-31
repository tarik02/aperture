import { useSessionSnapshot } from "../session.tsx";
import { useWorkbenchState } from "../workbench.tsx";

export interface DrawToggle {
  readonly isDrawing: boolean;
  readonly label: string;
  readonly toggle: () => void;
}

/** None while there is nobody to draw for but oneself. */
export function useDrawToggle(): DrawToggle | undefined {
  const { features, drawing, setDrawing } = useWorkbenchState();
  const members = useSessionSnapshot().presence?.members.length ?? 0;
  if (!features.presence || (members < 2 && !drawing)) {
    return undefined;
  }
  return {
    isDrawing: drawing,
    label: drawing ? "Stop drawing" : "Draw over the page for the others",
    toggle: () => setDrawing(!drawing),
  };
}
