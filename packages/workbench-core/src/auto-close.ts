import type { AutoClose, Target } from "@aperture-browser/session-client";
import { useNow } from "@aperture-browser/ui/hooks/use-now";

/** Seconds a tab is given from the menu, besides a time of one's own. */
export const AUTO_CLOSE_PRESETS: readonly number[] = [5 * 60, 15 * 60, 60 * 60, 4 * 60 * 60];
/** The last seconds of a tab's time, when its countdown asks to be seen. */
const CLOSING_SOON_MS = 30_000;

/** Milliseconds left of a tab's time at `now`. */
const leftAt = (autoClose: AutoClose, now: number) =>
  autoClose.closesAt === undefined ? autoClose.left : Math.max(0, autoClose.closesAt - now);

/** A time as a person says it: "15 minutes", "1 hour", "90 seconds". */
export function spokenTime(seconds: number): string {
  const [count, unit] =
    seconds > 0 && seconds % 3600 === 0
      ? [seconds / 3600, "hour"]
      : seconds > 0 && seconds % 60 === 0
        ? [seconds / 60, "minute"]
        : [seconds, "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** What is left as a tab has room to show it: "2h 5m", "14m", "45s". */
function shortLeft(milliseconds: number): string {
  const seconds = Math.ceil(milliseconds / 1000);
  if (seconds >= 3600) {
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${Math.floor(seconds / 3600)}h${minutes > 0 ? ` ${minutes}m` : ""}`;
  }
  if (seconds >= 60) {
    return `${Math.ceil(seconds / 60)}m`;
  }
  return `${seconds}s`;
}

export interface AutoCloseLeft {
  /** Its time runs, and does not stand while someone watches. */
  readonly running: boolean;
  readonly left: string;
  /** It is about to close. */
  readonly soon: boolean;
}

/** How long a tab has left before it closes by itself; none for one that stays. */
export function useAutoCloseLeft({ autoClose }: Target): AutoCloseLeft | undefined {
  const running = autoClose?.closesAt !== undefined;
  const now = useNow(running, 1000);
  if (autoClose === undefined) {
    return undefined;
  }
  const left = leftAt(autoClose, running ? now : Date.now());
  return { running, left: shortLeft(left), soon: running && left <= CLOSING_SOON_MS };
}

/** What a tab's preview says of the time it closes after. */
export const autoCloseNote = ({ after, closesAt }: AutoClose) =>
  `Closes once unused for ${spokenTime(after)}${
    closesAt === undefined ? " · waits while someone watches" : ""
  }`;

/** The seconds that so many minutes, as they are typed, are; none while that is no time. */
export function typedMinutes(minutes: string): number | undefined {
  const seconds = Number(minutes) * 60;
  return seconds > 0 ? seconds : undefined;
}
