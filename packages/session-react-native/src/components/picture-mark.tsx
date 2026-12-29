import type { ReactNode } from "react";
import { PortalInto } from "../ui/portal.tsx";
import { useWorkbench } from "../workbench/context.tsx";

/**
 * Lays its children on the picture and beneath what takes its input, for what only shows:
 * over it, a right click and the wheel are lost on desktops, also with `pointerEvents="none"`.
 */
export function PictureMark({ children }: { readonly children: ReactNode }) {
  return <PortalInto portal={useWorkbench().marks}>{children}</PortalInto>;
}
