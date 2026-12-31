import { useEffect, useRef, useState, type ReactNode } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { Recording, Size } from "@aperture-browser/session-client";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  PanelRight,
  Pause,
  Play,
  Scissors,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Button } from "@aperture-browser/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@aperture-browser/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@aperture-browser/ui/components/dropdown-menu";
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@aperture-browser/ui/components/slider";
import { ToggleGroup, ToggleGroupItem } from "@aperture-browser/ui/components/toggle-group";
import { usePointerBounds } from "@aperture-browser/ui/hooks/use-pointer-bounds";
import { cn } from "@aperture-browser/ui/utils";
import {
  fileNameOf,
  formatDuration,
  formatStarted,
  type Kept,
  keptPage,
  keptPreview,
  keptSize,
  type RecordingTrack,
  trackAt,
  type TrackPart,
  useAwake,
  useEditAgain,
  useKeptGallery,
  useRecordingVideo,
  useSession,
} from "@aperture-browser/workbench-core";
import { useWorkbench } from "../workbench/context.tsx";
import { Thumbnail } from "./menu-parts.tsx";
import { EditSettingsItems, KeptFacts } from "./recording-menu.tsx";

/** What the dialog is as wide as until what it shows has told its size. */
const UNKNOWN: Size = { width: 1280, height: 720 };

/** How long the bars over the picture stay once the pointer rests. */
const BARS_STAY_MS = 2500;

const BAR =
  "aperture:absolute aperture:inset-x-0 aperture:z-10 aperture:flex aperture:items-center aperture:gap-2 aperture:bg-background/70 aperture:backdrop-blur-md aperture:transition-opacity aperture:duration-200";

/**
 * One of the session's recordings or screenshots, as large as the window lets it be and no
 * larger than it is: a screenshot as the picture it is, a recording in a player that shows
 * what happened in it. The others are a panel away. Opened by the workbench's `view`.
 */
export function KeptGallery() {
  const { viewed, view } = useWorkbench();
  const session = useSession();
  const { isOpen, kept, showing, shown, newer, older } = useKeptGallery();
  const [listed, setListed] = useState(false);
  const [size, setSize] = useState<{ id: string; size: Size } | undefined>(undefined);
  const content =
    (size !== undefined && size.id === shown?.id ? size.size : undefined) ??
    (shown === undefined ? undefined : keptSize(shown)) ??
    UNKNOWN;

  // The bars show while the pointer moves, and while it rests on one of them.
  const [awake, wake] = useAwake(BARS_STAY_MS);
  const [onBar, setOnBar] = useState(false);
  const onBars = usePointerBounds({ enter: () => setOnBar(true), leave: () => setOnBar(false) });
  const [playingId, setPlayingId] = useState<string | undefined>(undefined);
  const resting = shown === undefined || shown.kind !== "recording" || playingId !== shown.id;
  const bars = awake || onBar || listed || resting;
  const bar = {
    "data-kept-bars": bars ? "shown" : "hidden",
    ref: onBars,
  };
  const hidden = bars ? undefined : "aperture:pointer-events-none aperture:opacity-0";

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (open) {
          wake();
        } else {
          view(undefined);
          setListed(false);
          setPlayingId(undefined);
        }
      }}
    >
      <DialogContent
        data-kept-gallery=""
        showCloseButton={false}
        className="aperture:flex aperture:max-w-none aperture:min-w-[min(26rem,calc(100vw-1rem))] aperture:flex-col aperture:gap-0 aperture:overflow-hidden aperture:bg-black aperture:p-0 aperture:max-sm:mx-auto aperture:sm:max-w-none"
        style={{
          // As wide as the picture, and as the window's width and height leave it.
          width: `min(${content.width}px, calc(100vw - 2rem), calc((100svh - 2rem) * ${content.width / content.height}))`,
        }}
        onPointerMove={wake}
        onKeyDown={wake}
      >
        <div
          className={cn("aperture:relative aperture:w-full", !bars && "aperture:cursor-none")}
          style={{ aspectRatio: `${content.width} / ${content.height}` }}
        >
          {shown === undefined ? (
            <p className="aperture:flex aperture:size-full aperture:items-center aperture:justify-center aperture:px-4 aperture:text-center aperture:text-sm aperture:text-white/80">
              It is no longer in the session's files.
            </p>
          ) : shown.kind === "screenshot" ? (
            <img
              key={shown.id}
              data-kept-shown="screenshot"
              src={session.fileUrl(shown.screenshot.file)}
              alt=""
              className="aperture:size-full aperture:object-contain"
            />
          ) : (
            <RecordingView
              key={shown.id}
              active={viewed === shown.id}
              kept={shown}
              bar={bar}
              hidden={hidden}
              onSize={(told) => setSize({ id: shown.id, size: told })}
              onPlayingChange={(playing) => setPlayingId(playing ? shown.id : undefined)}
              onActivity={wake}
            />
          )}
          <header
            {...bar}
            className={cn(BAR, "aperture:top-0 aperture:h-9 aperture:pr-1 aperture:pl-3", hidden)}
          >
            <DialogTitle className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:items-baseline aperture:gap-2 aperture:text-xs aperture:font-normal">
              <span className="aperture:shrink-0 aperture:font-medium aperture:tabular-nums">
                {shown === undefined ? "Recordings and screenshots" : formatStarted(shown.at)}
              </span>
              {shown === undefined ? null : <KeptFacts kept={shown} />}
              {shown === undefined ? null : (
                <span className="aperture:min-w-0 aperture:flex-1 aperture:truncate aperture:text-muted-foreground">
                  {keptPage(shown)}
                </span>
              )}
            </DialogTitle>
            <div className="aperture:flex aperture:shrink-0 aperture:items-center">
              {shown?.kind === "screenshot" ? (
                <FileLinks
                  href={session.fileUrl(shown.screenshot.file)}
                  file={shown.screenshot.file}
                />
              ) : null}
              <BarButton
                label="Newer"
                disabled={newer === undefined}
                onClick={() => {
                  wake();
                  newer?.();
                }}
              >
                <ChevronLeft />
              </BarButton>
              <BarButton
                label="Older"
                disabled={older === undefined}
                onClick={() => {
                  wake();
                  older?.();
                }}
              >
                <ChevronRight />
              </BarButton>
              <BarButton
                label="All recordings and screenshots"
                pressed={listed}
                data-kept-list-button=""
                onClick={() => setListed(!listed)}
              >
                <PanelRight />
              </BarButton>
              <DialogClose
                render={<Button type="button" variant="ghost" size="icon-xs" aria-label="Close" />}
              >
                <X />
              </DialogClose>
            </div>
          </header>
          {listed ? (
            <KeptList
              kept={kept}
              viewed={showing}
              onView={(id) => {
                wake();
                view(id);
                setListed(false);
              }}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BarButton({
  label,
  pressed,
  children,
  ...props
}: {
  label: string;
  pressed?: boolean;
  children: ReactNode;
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={cn(pressed && "aperture:bg-foreground/10")}
      {...props}
    >
      {children}
    </Button>
  );
}

/**
 * The link every kept file has, to a file on this machine. A file of the session's is
 * shown here or kept, and is no page of its own: the session answers with it as a file.
 */
function FileLinks({ href, file }: { href: string; file: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label="Download"
      title="Download"
      render={<a href={href} download={fileNameOf(file)} />}
    >
      <Download />
    </Button>
  );
}

function RecordingView({
  active,
  kept,
  bar,
  hidden,
  onSize,
  onPlayingChange,
  onActivity,
}: {
  active: boolean;
  kept: Kept & { kind: "recording" };
  /** What makes the player's bar one of the bars over the picture. */
  bar: Record<string, unknown>;
  /** The classes that hide the bars, while they are hidden. */
  hidden: string | undefined;
  onSize: (size: Size) => void;
  /** Tells whether the video plays, which lets the bars hide while resting. */
  onPlayingChange: (playing: boolean) => void;
  onActivity: () => void;
}) {
  const session = useSession();
  const { recording } = kept;
  const {
    hasEdit,
    isRaw,
    setRaw,
    file,
    url: src,
    track,
    duration: told,
  } = useRecordingVideo(recording);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [failed, setFailed] = useState<string | undefined>(undefined);

  // The playhead moves with the picture, which says where it is less often than it is drawn.
  useEffect(() => {
    if (!playing) {
      return undefined;
    }
    let frame = requestAnimationFrame(function follow() {
      setTime(videoRef.current?.currentTime ?? 0);
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const duration = told ?? length;

  const toggle = () => {
    const video = videoRef.current;
    if (video === null) {
      return;
    }
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const seek = (seconds: number) => {
    const video = videoRef.current;
    if (video !== null) {
      video.currentTime = Math.min(Math.max(seconds, 0), duration);
      setTime(video.currentTime);
    }
  };

  useHotkey("Space", toggle, { enabled: active });
  useHotkey("ArrowLeft", () => seek(time - 5), { enabled: active });
  useHotkey("ArrowRight", () => seek(time + 5), { enabled: active });

  return (
    <div className="aperture:flex aperture:size-full aperture:items-center aperture:justify-center">
      {failed === undefined ? (
        <video
          key={src}
          ref={videoRef}
          data-kept-shown="recording"
          src={src}
          poster={keptPreview(kept, session.fileUrl)}
          playsInline
          preload="metadata"
          muted={muted}
          onClick={toggle}
          onPlay={() => {
            setPlaying(true);
            onPlayingChange(true);
          }}
          onPause={() => {
            setPlaying(false);
            onPlayingChange(false);
          }}
          onEnded={() => {
            setPlaying(false);
            onPlayingChange(false);
          }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            setLength(Number.isFinite(video.duration) ? video.duration : 0);
            setTime(0);
            if (video.videoWidth > 0 && video.videoHeight > 0) {
              onSize({ width: video.videoWidth, height: video.videoHeight });
            }
          }}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onError={() =>
            setFailed(
              recording.failure ??
                (isRaw && hasEdit
                  ? "This browser does not play the raw recording. Download it, or watch the edit."
                  : "This browser does not play the file. Download it instead."),
            )
          }
          className="aperture:size-full aperture:object-contain aperture:outline-none"
        />
      ) : (
        <p className="aperture:max-w-sm aperture:px-4 aperture:text-center aperture:text-sm aperture:text-white/80">
          {failed}
        </p>
      )}
      <div
        {...bar}
        data-kept-player=""
        className={cn(BAR, "aperture:bottom-0 aperture:h-9 aperture:px-1", hidden)}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={playing ? "Pause" : "Play"}
          disabled={failed !== undefined}
          onClick={toggle}
        >
          {playing ? <Pause /> : <Play />}
        </Button>
        <span className="aperture:shrink-0 aperture:text-xs aperture:text-muted-foreground aperture:tabular-nums">
          {formatDuration(time * 1000)} / {formatDuration(duration * 1000)}
        </span>
        <Track
          duration={duration}
          time={time}
          track={track}
          onSeek={(seconds) => {
            onActivity();
            seek(seconds);
          }}
        />
        {hasEdit ? (
          <ToggleGroup
            value={[isRaw ? "raw" : "edit"]}
            spacing={0}
            className="aperture:shrink-0 aperture:rounded-md aperture:bg-foreground/10 aperture:p-0.5"
            onValueChange={(next) => {
              const picked = next.at(-1);
              if (picked !== "raw" && picked !== "edit") {
                return;
              }
              setRaw(picked === "raw");
              setFailed(undefined);
              setPlaying(false);
              onPlayingChange(false);
            }}
          >
            <ToggleGroupItem
              value="edit"
              title="With the cuts and marks of its edit"
              className={cn(
                "aperture:h-5 aperture:min-w-0 aperture:rounded aperture:px-1.5 aperture:text-xs aperture:leading-5 aperture:aria-pressed:bg-background",
                !isRaw
                  ? "aperture:bg-background aperture:shadow-xs"
                  : "aperture:text-muted-foreground aperture:hover:bg-transparent aperture:hover:text-foreground",
              )}
            >
              Edit
            </ToggleGroupItem>
            <ToggleGroupItem
              value="raw"
              title="The video as it was recorded"
              className={cn(
                "aperture:h-5 aperture:min-w-0 aperture:rounded aperture:px-1.5 aperture:text-xs aperture:leading-5 aperture:aria-pressed:bg-background",
                isRaw
                  ? "aperture:bg-background aperture:shadow-xs"
                  : "aperture:text-muted-foreground aperture:hover:bg-transparent aperture:hover:text-foreground",
              )}
            >
              Raw
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <div className="aperture:flex aperture:shrink-0 aperture:items-center">
          <EditAgain recording={recording} />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={muted ? "Unmute" : "Mute"}
            aria-pressed={muted}
            onClick={() => setMuted(!muted)}
          >
            {muted ? <VolumeX /> : <Volume2 />}
          </Button>
          <FileLinks href={src} file={file} />
        </div>
      </div>
    </div>
  );
}

function EditAgain({ recording }: { recording: Recording }) {
  const again = useEditAgain(recording);
  if (again === undefined) {
    return null;
  }
  const { settings, choose, isMaking, make } = again;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Edit again…"
            title={isMaking ? "The edit is being made" : "Edit again…"}
            data-kept-edit-again=""
            disabled={make === undefined}
          />
        }
      >
        <Scissors />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="aperture:w-64">
        <DropdownMenuLabel>Edit again</DropdownMenuLabel>
        <EditSettingsItems settings={settings} onChange={choose} />
        <DropdownMenuSeparator />
        <DropdownMenuItem data-kept-edit-make="" onClick={make}>
          <Scissors />
          Make the edit
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The player's track: where the picture is, where to take it, and what happened when. The
 * automation's tools are bars above the line, clicks are dots on it, and the stretches the
 * edit sped up or cut are marked along it. Pointing tells what is there.
 */
function Track({
  duration,
  time,
  track,
  onSeek,
}: {
  /** In seconds, as `time` is. */
  duration: number;
  time: number;
  track: RecordingTrack;
  onSeek: (seconds: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [pointed, setPointed] = useState<number | undefined>(undefined);
  const max = Math.max(duration, 0.001);
  const total = Math.max(duration * 1000, 1);
  const share = (ms: number) => `${Math.min(Math.max(ms / total, 0), 1) * 100}%`;
  const place = ({ start, end }: TrackPart) => ({
    left: share(start),
    width: `calc(${share(end)} - ${share(start)})`,
  });

  const msAt = (clientX: number) => {
    const box = trackRef.current?.getBoundingClientRect();
    if (box === undefined || box.width === 0) {
      return 0;
    }
    return Math.min(Math.max((clientX - box.left) / box.width, 0), 1) * total;
  };

  const there = pointed === undefined ? undefined : trackAt(track, pointed, total);

  return (
    <Slider
      min={0}
      max={max}
      step={0.05}
      largeStep={5}
      thumbAlignment="center"
      value={Math.min(Math.max(time, 0), max)}
      className="aperture:min-w-0 aperture:flex-1"
      onValueChange={(value) => onSeek(typeof value === "number" ? value : (value[0] ?? 0))}
    >
      <SliderControl
        ref={trackRef}
        data-kept-track=""
        className="aperture:block aperture:h-9 aperture:min-w-0 aperture:cursor-pointer aperture:outline-none"
        onPointerMove={(event) => setPointed(msAt(event.clientX))}
        onPointerLeave={() => setPointed(undefined)}
      >
        {track.runs.map((run, index) => (
          <span
            key={index}
            data-kept-run={run.label}
            className="aperture:absolute aperture:top-1.5 aperture:h-0.5 aperture:min-w-0.5 aperture:rounded-full aperture:bg-foreground/35"
            style={place(run)}
          />
        ))}
        {track.calls.map((call, index) => (
          <span
            key={index}
            data-kept-call=""
            className={cn(
              "aperture:absolute aperture:top-2.5 aperture:h-1 aperture:min-w-1 aperture:rounded-full",
              call.isFailed ? "aperture:bg-destructive" : "aperture:bg-sky-500",
            )}
            style={place(call)}
          />
        ))}
        <SliderTrack className="aperture:absolute aperture:inset-x-0 aperture:top-5 aperture:h-1 aperture:overflow-visible">
          <span className="aperture:pointer-events-none aperture:absolute aperture:inset-0 aperture:overflow-hidden aperture:rounded-full">
            {track.stretches.map((stretch, index) => (
              <span
                key={index}
                className={cn(
                  "aperture:absolute aperture:inset-y-0",
                  stretch.isCut ? "aperture:bg-foreground/35" : "aperture:bg-amber-500/60",
                )}
                style={place(stretch)}
              />
            ))}
            <SliderIndicator />
          </span>
          <SliderThumb
            aria-label="Position in the recording"
            aria-valuetext={formatDuration(time * 1000)}
            className="aperture:h-4 aperture:w-0.5 aperture:rounded-full aperture:bg-primary aperture:opacity-100"
          />
        </SliderTrack>
        {track.marks.map((mark, index) => (
          <span
            key={index}
            data-kept-mark={mark.kind}
            className={cn(
              "aperture:absolute aperture:top-4.5 aperture:size-2 aperture:-translate-x-1/2 aperture:rounded-full aperture:ring-1 aperture:ring-background",
              mark.kind === "caption" ? "aperture:bg-amber-500" : "aperture:bg-foreground/70",
            )}
            style={{ left: share(mark.start) }}
          />
        ))}
        {pointed === undefined || there === undefined ? null : (
          <span
            data-kept-track-tip=""
            className="aperture:pointer-events-none aperture:absolute aperture:bottom-full aperture:z-10 aperture:mb-1 aperture:flex aperture:w-max aperture:max-w-64 aperture:-translate-x-1/2 aperture:flex-col aperture:gap-0.5 aperture:rounded-md aperture:bg-popover aperture:px-2 aperture:py-1 aperture:text-xs aperture:text-popover-foreground aperture:shadow-md aperture:ring-1 aperture:ring-foreground/10"
            style={{ left: `clamp(4rem, ${share(pointed)}, calc(100% - 4rem))` }}
          >
            <span className="aperture:text-muted-foreground aperture:tabular-nums">
              {formatDuration(pointed)}
            </span>
            {there.told.map(({ label, lasts }, index) => (
              <span key={index} className="aperture:truncate">
                {label}
                {lasts === undefined ? null : (
                  <span className="aperture:text-muted-foreground"> · {lasts}</span>
                )}
              </span>
            ))}
            {there.stretch === undefined ? null : (
              <span className="aperture:text-muted-foreground">{there.stretch}</span>
            )}
          </span>
        )}
      </SliderControl>
    </Slider>
  );
}

/** Everything kept, as a panel over the picture's right side. */
function KeptList({
  kept,
  viewed,
  onView,
}: {
  kept: readonly Kept[];
  viewed: string | undefined;
  onView: (id: string) => void;
}) {
  const session = useSession();

  return (
    <div
      data-kept-list=""
      className="aperture:absolute aperture:top-9 aperture:right-0 aperture:bottom-0 aperture:z-20 aperture:flex aperture:w-72 aperture:max-w-full aperture:flex-col aperture:gap-0.5 aperture:overflow-y-auto aperture:border-l aperture:bg-popover aperture:p-1.5 aperture:shadow-lg aperture:animate-in aperture:slide-in-from-right-4 aperture:fade-in-0 aperture:duration-150"
    >
      {kept.map((one) => (
        <button
          key={one.id}
          type="button"
          aria-current={one.id === viewed}
          className={cn(
            "aperture:flex aperture:items-center aperture:gap-2 aperture:rounded-md aperture:p-1.5 aperture:text-left aperture:text-sm aperture:outline-none aperture:hover:bg-muted aperture:focus-visible:bg-muted",
            one.id === viewed && "aperture:bg-muted",
          )}
          onClick={() => onView(one.id)}
        >
          <Thumbnail src={keptPreview(one, session.fileUrl)}>
            {one.kind === "recording" ? <Film /> : <Camera />}
          </Thumbnail>
          <span className="aperture:flex aperture:min-w-0 aperture:flex-1 aperture:flex-col">
            <span className="aperture:tabular-nums">{formatStarted(one.at)}</span>
            <KeptFacts kept={one} />
          </span>
        </button>
      ))}
    </div>
  );
}
