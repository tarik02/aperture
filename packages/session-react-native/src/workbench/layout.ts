import { createContext, use } from "react";

export interface WorkbenchLayout {
  /** The picture with a bar at its foot, for a thumb, in place of rows above it. */
  readonly isPhone: boolean;
  /** How much of the workbench the keyboard on the screen covers, from below. */
  readonly covered: number;
}

export const LayoutContext = createContext<WorkbenchLayout>({ isPhone: false, covered: 0 });

export const useLayout = (): WorkbenchLayout => use(LayoutContext);
