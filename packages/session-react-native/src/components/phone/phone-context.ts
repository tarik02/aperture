import { createContext } from "react";
import type { Files } from "../../workbench/files.ts";

export interface PhoneState {
  readonly hideBar: () => void;
  readonly onMenu: (isOpen: boolean) => void;
  readonly files: Pick<Files, "label" | "setOpen"> | undefined;
}

export const PhoneContext = createContext<PhoneState>({
  hideBar: () => undefined,
  onMenu: () => undefined,
  files: undefined,
});
