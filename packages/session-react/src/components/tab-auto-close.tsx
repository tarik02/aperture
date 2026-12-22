import { useId, useState } from "react";
import { Timer, TimerOff } from "lucide-react";
import type { AutoClose, Target } from "@aperture-browser/session-client";
import { Button } from "@aperture-browser/ui/components/button";
import {
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@aperture-browser/ui/components/context-menu";
import { Input } from "@aperture-browser/ui/components/input";
import { useNow } from "@aperture-browser/ui/hooks/use-now";
import { cn } from "@aperture-browser/ui/utils";
import { useInputState } from "../hooks/use-actions.ts";
import { useSession } from "../session.tsx";
import type { WorkbenchSlotProps } from "../workbench/contributions.ts";

/** Seconds a tab is given from the menu, besides a time of one's own. */
const PRESETS: readonly number[] = [5 * 60, 15 * 60, 60 * 60, 4 * 60 * 60];
const NEVER = "never";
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

/** How long a tab has left before it closes by itself, shown on the tab. */
export function TabAutoCloseBadge({ target }: { target: Target }) {
  const autoClose = target.autoClose;
  const running = autoClose?.closesAt !== undefined;
  const now = useNow(running, 1000);

  if (autoClose === undefined) {
    return null;
  }
  const left = leftAt(autoClose, running ? now : Date.now());
  const soon = running && left <= CLOSING_SOON_MS;
  return (
    <span
      data-browser-tab-auto-close={running ? "running" : "paused"}
      className={cn(
        "aperture:flex aperture:shrink-0 aperture:items-center aperture:gap-0.5 aperture:rounded-sm aperture:px-0.5 aperture:text-[0.625rem] aperture:tabular-nums aperture:text-muted-foreground",
        soon &&
          "aperture:animate-pulse aperture:bg-destructive/10 aperture:font-medium aperture:text-destructive",
      )}
    >
      <Timer aria-hidden className="aperture:size-3" />
      {shortLeft(left)}
      <span className="aperture:sr-only">left before the tab closes</span>
    </span>
  );
}

/** What a tab's preview says of the time it closes after. */
export function TabAutoCloseNote({ target }: { target: Target }) {
  const autoClose = target.autoClose;
  if (autoClose === undefined) {
    return null;
  }
  const running = autoClose.closesAt !== undefined;
  return (
    <span
      data-browser-tab-preview-auto-close=""
      className="aperture:flex aperture:items-center aperture:gap-1 aperture:text-xs aperture:text-muted-foreground"
    >
      <Timer aria-hidden className="aperture:size-3 aperture:shrink-0" />
      Closes once unused for {spokenTime(autoClose.after)}
      {running ? "" : " · waits while someone watches"}
    </span>
  );
}

/**
 * How long the tab may sit unused before it closes by itself: a time of the menu's, one of
 * one's own, or never.
 */
export function TabAutoCloseItem({ target }: WorkbenchSlotProps) {
  const session = useSession();
  const { changes } = useInputState();
  const after = target?.autoClose?.after;
  const value = after === undefined ? NEVER : String(after);

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={!changes || target === undefined}>
        {after === undefined ? <TimerOff /> : <Timer />}
        <span className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:items-center aperture:justify-between aperture:gap-3">
          <span data-menu-title="" className="aperture:shrink-0">
            Auto close after inactivity
          </span>
          <span className="aperture:truncate aperture:text-muted-foreground">
            {after === undefined ? "Never" : spokenTime(after)}
          </span>
        </span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="aperture:w-56">
        <ContextMenuRadioGroup
          aria-label="How long the tab may sit unused"
          value={value}
          onValueChange={(chosen) => {
            if (target !== undefined) {
              session.setAutoClose(target.tab, chosen === NEVER ? undefined : Number(chosen));
            }
          }}
        >
          {PRESETS.map((seconds) => (
            <ContextMenuRadioItem
              key={seconds}
              value={String(seconds)}
              data-tab-auto-close={seconds}
              closeOnClick
            >
              {spokenTime(seconds)}
            </ContextMenuRadioItem>
          ))}
          <ContextMenuRadioItem value={NEVER} data-tab-auto-close={NEVER} closeOnClick>
            Never
          </ContextMenuRadioItem>
        </ContextMenuRadioGroup>
        <ContextMenuSeparator />
        {target === undefined ? null : (
          <CustomTime
            key={after ?? NEVER}
            after={after}
            onApply={(seconds) => session.setAutoClose(target.tab, seconds)}
          />
        )}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

function CustomTime({
  after,
  onApply,
}: {
  after: number | undefined;
  onApply: (seconds: number) => void;
}) {
  const id = useId();
  const [minutes, setMinutes] = useState(
    after === undefined || after % 60 !== 0 ? "" : String(after / 60),
  );
  const seconds = minutes === "" ? undefined : Number(minutes) * 60;
  const valid = seconds !== undefined && seconds > 0;

  return (
    <div
      className="aperture:grid aperture:gap-2 aperture:px-1.5 aperture:py-1.5"
      // Typing a time is not the menu's typeahead, and a click in the field closes nothing.
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <span className="aperture:text-xs aperture:font-medium aperture:text-muted-foreground">
        Custom
      </span>
      <div className="aperture:flex aperture:items-center aperture:gap-2">
        <Input
          id={id}
          type="text"
          inputMode="numeric"
          aria-label="Minutes"
          data-tab-auto-close-minutes=""
          value={minutes}
          onChange={(event) => setMinutes(event.currentTarget.value.replaceAll(/\D/gu, ""))}
          onFocus={(event) => event.currentTarget.select()}
          className="aperture:h-7 aperture:tabular-nums"
        />
        <label htmlFor={id} className="aperture:text-xs aperture:text-muted-foreground">
          minutes
        </label>
      </div>
      <Button
        type="button"
        size="sm"
        className="aperture:h-7"
        disabled={!valid || seconds === after}
        onClick={() => {
          if (valid) {
            onApply(seconds);
          }
        }}
      >
        Apply
      </Button>
    </div>
  );
}
