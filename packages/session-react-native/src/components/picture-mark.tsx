import type { ReactNode } from "react";
import { PortalInto } from "../ui/portal.tsx";
import { useWorkbench } from "../workbench/context.tsx";

/** For what only shows: over the input it would take the right click and the wheel on desktops. */
export function PictureMark({ children }: { readonly children: ReactNode }) {
  return <PortalInto portal={useWorkbench().marks}>{children}</PortalInto>;
}
