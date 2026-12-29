import { createContext, use } from "react";

export interface WorkbenchLayout {
  readonly isPhone: boolean;
  /** How much of the workbench the keyboard on the screen covers, from below. */
  readonly covered: number;
}

export const LayoutContext = createContext<WorkbenchLayout>({ isPhone: false, covered: 0 });

export const useLayout = (): WorkbenchLayout => use(LayoutContext);
