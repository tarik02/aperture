import type { PageMode, Target } from "@aperture-browser/session-client";

export const PAGE_MODES: readonly {
  readonly mode: PageMode;
  readonly label: string;
  readonly detail: string;
}[] = [
  { mode: "auto", label: "Auto", detail: "As on the device of whoever holds the tab." },
  { mode: "desktop", label: "Desktop", detail: "As a desktop's browser shows it." },
  { mode: "mobile", label: "Mobile", detail: "As a phone's browser shows it." },
];

/** How a tab's pages are shown, as its menu says it. */
export function pageModeShown(target: Target | undefined): string {
  if (target?.mode === "auto") {
    return `Auto · ${target.mobile ? "mobile" : "desktop"}`;
  }
  return PAGE_MODES.find((one) => one.mode === target?.mode)?.label ?? "";
}
