import { createContext } from "react";

export interface PhoneState {
  readonly hideBar: () => void;
  readonly onMenu: (isOpen: boolean) => void;
}

export const PhoneContext = createContext<PhoneState>({
  hideBar: () => undefined,
  onMenu: () => undefined,
});
