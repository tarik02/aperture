import { useId, useState } from "react";
import { Timer, TimerOff } from "lucide-react";
import type { Target } from "@aperture-browser/session-client";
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
import { cn } from "@aperture-browser/ui/utils";
import {
  AUTO_CLOSE_PRESETS,
  autoCloseNote,
  spokenTime,
  typedMinutes,
  useAutoCloseLeft,
  useInputState,
  useSession,
  type WorkbenchSlotProps,
} from "@aperture-browser/workbench-core";

const NEVER = "never";

/** How long a tab has left before it closes by itself, shown on the tab. */
export function TabAutoCloseBadge({ target }: { target: Target }) {
  const time = useAutoCloseLeft(target);

  if (time === undefined) {
    return null;
  }
  return (
    <span
      data-browser-tab-auto-close={time.running ? "running" : "paused"}
      className={cn(
        "aperture:flex aperture:shrink-0 aperture:items-center aperture:gap-0.5 aperture:rounded-sm aperture:px-0.5 aperture:text-[0.625rem] aperture:tabular-nums aperture:text-muted-foreground",
        time.soon &&
          "aperture:animate-pulse aperture:bg-destructive/10 aperture:font-medium aperture:text-destructive",
      )}
    >
      <Timer aria-hidden className="aperture:size-3" />
      {time.left}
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
  return (
    <span
      data-browser-tab-preview-auto-close=""
      className="aperture:flex aperture:items-center aperture:gap-1 aperture:text-xs aperture:text-muted-foreground"
    >
      <Timer aria-hidden className="aperture:size-3 aperture:shrink-0" />
      {autoCloseNote(autoClose)}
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
          {AUTO_CLOSE_PRESETS.map((seconds) => (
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
  const seconds = typedMinutes(minutes);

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
        disabled={seconds === undefined || seconds === after}
        onClick={() => {
          if (seconds !== undefined) {
            onApply(seconds);
          }
        }}
      >
        Apply
      </Button>
    </div>
  );
}
