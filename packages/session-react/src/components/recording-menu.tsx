import { Fragment } from "react";
import {
  Camera,
  Circle,
  CircleAlert,
  CircleCheck,
  Film,
  Gauge,
  Images,
  Loader2,
  Square,
} from "lucide-react";
import type { Pace } from "@aperture-browser/session-client";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@aperture-browser/ui/components/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@aperture-browser/ui/components/tooltip";
import { useNow } from "@aperture-browser/ui/hooks/use-now";
import {
  CAPTURES,
  choiceLabel,
  EDIT_RATES,
  type EditSettings,
  formatBytes,
  formatDuration,
  formatStarted,
  IDLES,
  type Kept,
  keptOf,
  PACES,
  recordingIsEdited,
  useRecordingActs,
  useRecordingSettings,
  useSession,
  useSessionSnapshot,
  useSetPace,
} from "@aperture-browser/workbench-core";
import { useWorkbench } from "../workbench/context.tsx";
import { Described, SettingSubTrigger, Thumbnail } from "./menu-parts.tsx";

/** How many recordings that ended and screenshots the menu lists. */
const LISTED = 6;

/** Starts a recording of the watched tab. */
export function RecordItem() {
  const { allowed, record } = useRecordingActs();
  return (
    <DropdownMenuItem disabled={record === undefined} onClick={record}>
      <Circle />
      {allowed ? (
        "Record this tab"
      ) : (
        <Described title="Record this tab">Not yours to make here</Described>
      )}
    </DropdownMenuItem>
  );
}

/** The recordings that run, each with the means to stop it. */
export function RunningRecordingItems() {
  const { running } = useRecordingActs();
  const now = useNow(running.length > 0);

  return running.map(({ recording, name, stop }) => (
    <Fragment key={recording.id}>
      <DropdownMenuLabel>
        <span className="aperture:flex aperture:min-w-0 aperture:items-center aperture:justify-between aperture:gap-2">
          <span className="aperture:flex aperture:min-w-0 aperture:items-center aperture:gap-1.5">
            <span className="aperture:size-2 aperture:shrink-0 aperture:animate-pulse aperture:rounded-full aperture:bg-destructive" />
            <span className="aperture:truncate">{name}</span>
          </span>
          <span className="aperture:shrink-0 aperture:tabular-nums">
            {formatDuration(Math.max(0, now - recording.started_at_ms))}
          </span>
        </span>
      </DropdownMenuLabel>
      <DropdownMenuItem disabled={stop === undefined} onClick={stop}>
        <Square />
        Stop recording
      </DropdownMenuItem>
    </Fragment>
  ));
}

/**
 * What the session kept of its tabs: the recordings that ended and the screenshots, as one
 * list. Each opens in the gallery.
 */
export function KeptItems() {
  const { recordings, view } = useWorkbench();
  const session = useSession();
  const kept = keptOf(recordings);

  if (kept.length === 0) {
    return null;
  }
  return (
    <>
      <DropdownMenuLabel>Recordings and screenshots</DropdownMenuLabel>
      {kept.slice(0, LISTED).map((one) => (
        <DropdownMenuItem
          key={one.id}
          data-kept={one.kind}
          data-kept-id={one.id}
          onClick={() => view(one.id)}
        >
          <Thumbnail src={keptPreview(one, session.fileUrl)}>
            {one.kind === "recording" ? <Film /> : <Camera />}
          </Thumbnail>
          <span className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:flex-col">
            <span className="aperture:tabular-nums">{formatStarted(one.at)}</span>
            <KeptFacts kept={one} />
          </span>
        </DropdownMenuItem>
      ))}
      {kept.length > LISTED ? (
        <DropdownMenuItem onClick={() => view(kept[0]?.id)}>
          <Images />
          All {kept.length}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

export function keptPreview(kept: Kept, fileUrl: (path: string) => string): string | undefined {
  if (kept.kind === "screenshot") {
    return fileUrl(kept.screenshot.preview);
  }
  return kept.recording.preview === null ? undefined : fileUrl(kept.recording.preview);
}

/** What a kept thing is and how it went, in a line. */
export function KeptFacts({ kept }: { kept: Kept }) {
  if (kept.kind === "screenshot") {
    return (
      <span className="aperture:truncate aperture:text-xs aperture:text-muted-foreground">
        Screenshot · {formatBytes(kept.screenshot.bytes)}
      </span>
    );
  }
  const { recording } = kept;
  const editing = recordingIsEdited(recording);
  const failed = recording.state === "failed" || recording.edit?.state === "failed";
  let state = "Finished";
  if (recording.state === "failed") {
    state = "Failed";
  } else if (editing) {
    state = "Editing";
  } else if (recording.edit?.state === "failed") {
    state = "Edit failed";
  }
  const facts = [
    "Recording",
    recording.duration_ms === null ? undefined : formatDuration(recording.duration_ms),
    recording.bytes === null ? undefined : formatBytes(recording.bytes),
    state,
  ].filter((fact) => fact !== undefined);

  return (
    <span
      data-recording-state={state}
      className="aperture:flex aperture:min-w-0 aperture:items-center aperture:gap-1 aperture:text-xs aperture:text-muted-foreground aperture:[&_svg]:size-3 aperture:[&_svg]:shrink-0"
    >
      {editing ? <Loader2 className="aperture:animate-spin" /> : null}
      {!editing && failed ? <CircleAlert className="aperture:text-destructive" /> : null}
      {!editing && !failed ? <CircleCheck className="aperture:text-emerald-600" /> : null}
      <span className="aperture:truncate">{facts.join(" · ")}</span>
    </span>
  );
}

/** Takes a screenshot of the watched tab, which the session keeps in its files. */
export function ScreenshotItem() {
  const { allowed, takeScreenshot } = useRecordingActs();
  return (
    <DropdownMenuItem
      disabled={takeScreenshot === undefined}
      closeOnClick={false}
      onClick={takeScreenshot}
    >
      <Camera />
      {allowed ? "Screenshot" : <Described title="Screenshot">Not yours to make here</Described>}
    </DropdownMenuItem>
  );
}

/** How a new recording is made, and how the one that stops is edited. */
export function RecordingSettingsItems() {
  const [settings, onChange] = useRecordingSettings();

  return (
    <>
      <DropdownMenuLabel>New recording</DropdownMenuLabel>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuCheckboxItem
              checked={settings.follow}
              closeOnClick={false}
              onCheckedChange={(follow) => onChange({ ...settings, follow })}
            />
          }
        >
          Follow automation
        </TooltipTrigger>
        <TooltipContent side="left">
          The recording goes on with whichever tab automation acts on, in the same video.
        </TooltipContent>
      </Tooltip>
      <DropdownMenuLabel>When a recording stops</DropdownMenuLabel>
      <EditSettingsItems
        settings={settings}
        onChange={(edit) => onChange({ ...settings, ...edit })}
      />
    </>
  );
}

const isPace = (value: unknown): value is Pace => PACES.some((one) => one.pace === value);

/** The session's pace: how automation moves the pointer and types. */
export function AutomationPaceItem() {
  const { features } = useWorkbench();
  const snapshot = useSessionSnapshot();
  const setPace = useSetPace();

  if (!features.recordings) {
    return null;
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={!snapshot.features.recordings.write}>
        <Gauge />
        <span className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:items-center aperture:justify-between aperture:gap-3">
          <span data-menu-title="" className="aperture:shrink-0">
            Automation pace
          </span>
          <span className="aperture:truncate aperture:text-muted-foreground">
            {PACES.find((one) => one.pace === snapshot.pace)?.label}
          </span>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="aperture:w-64">
        <DropdownMenuRadioGroup
          aria-label="Automation pace"
          value={snapshot.pace}
          onValueChange={(value) => {
            if (isPace(value)) {
              setPace(value);
            }
          }}
        >
          {PACES.map(({ pace, label, detail }) => (
            <DropdownMenuRadioItem key={pace} value={pace} closeOnClick={false}>
              <Described title={label}>{detail}</Described>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** How an edit is made: what a recording is stopped with, or edited again with. */
export function EditSettingsItems({
  settings,
  onChange,
}: {
  settings: EditSettings;
  onChange: (settings: EditSettings) => void;
}) {
  const bursts = settings.capture === "bursts";

  return (
    <>
      <DropdownMenuSub>
        <SettingSubTrigger name="Capture" value={choiceLabel(CAPTURES, settings.capture)} />
        <DropdownMenuSubContent className="aperture:w-64">
          <DropdownMenuRadioGroup
            aria-label="Capture"
            value={settings.capture}
            onValueChange={(value) => {
              if (value === "continuous" || value === "bursts") {
                onChange({ ...settings, capture: value });
              }
            }}
          >
            {CAPTURES.map(({ value, label, title = label, detail }) => (
              <DropdownMenuRadioItem key={value} value={value} closeOnClick={false}>
                <Described title={title}>{detail}</Described>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <SettingSubTrigger
          name="Quiet stretches"
          value={bursts ? "Continuous only" : choiceLabel(IDLES, settings.idle)}
        />
        <DropdownMenuSubContent className="aperture:w-64">
          <DropdownMenuRadioGroup
            aria-label="Quiet stretches"
            value={settings.idle}
            onValueChange={(value) => {
              if (value === "keep" || value === "cut" || value === "speed") {
                onChange({ ...settings, idle: value });
              }
            }}
          >
            {IDLES.map(({ value, label, detail }) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                disabled={bursts}
                closeOnClick={false}
              >
                <Described title={label}>{detail}</Described>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <SettingSubTrigger name="Frame rate" value={`${settings.fps} fps`} />
        <DropdownMenuSubContent className="aperture:w-44">
          <DropdownMenuRadioGroup
            aria-label="Frame rate"
            value={String(settings.fps)}
            onValueChange={(value) => {
              const fps = EDIT_RATES.find((rate) => String(rate) === value);
              if (fps !== undefined) {
                onChange({ ...settings, fps });
              }
            }}
          >
            {EDIT_RATES.map((rate) => (
              <DropdownMenuRadioItem key={rate} value={String(rate)} closeOnClick={false}>
                {rate} fps
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuCheckboxItem
              checked={settings.ripple}
              closeOnClick={false}
              onCheckedChange={(ripple) => onChange({ ...settings, ripple })}
            />
          }
        >
          Highlight clicks
        </TooltipTrigger>
        <TooltipContent side="left">
          Marks clicks with a ripple in the recording edit. The raw recording stays as it is.
        </TooltipContent>
      </Tooltip>
    </>
  );
}
