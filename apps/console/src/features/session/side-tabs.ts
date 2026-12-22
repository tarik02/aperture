import { createContext } from "react";

/** What the sidebar has for the open session's tabs, while it shows them. */
export const SideTabsElement = createContext<HTMLElement | null>(null);
