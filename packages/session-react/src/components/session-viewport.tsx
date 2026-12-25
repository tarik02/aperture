import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import * as Effect from "effect/Effect";
import { SESSION_FILES_MIME } from "@aperture-browser/session-client";
import { useDebouncedCallback } from "@aperture-browser/ui/hooks/use-debounced-callback";
import { useFork } from "@aperture-browser/ui/hooks/use-effect";
import { useElementSize } from "@aperture-browser/ui/hooks/use-element-size";
import { useSession, useSessionSnapshot } from "../session.tsx";

export interface SessionViewportProps {
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  /** Laid over the picture, such as the connection's state. */
  readonly children?: ReactNode;
}

const PICTURE_WITHIN_MS = 1000;
/** How long after the room for the picture last changed it counts as still changing. */
const RESIZED_AFTER_MS = 200;
const SETTLING_BLUR_PX = 6;
const SETTLING_FADE_MS = 160;

interface Size {
  readonly width: number;
  readonly height: number;
}

const ZERO_SIZE: Size = { width: 0, height: 0 };

/**
 * The watched target's picture, and its input: the pointer, the wheel, the keyboard, the
 * clipboard and what is dropped on it. The picture is shown at the target's own size, and
 * smaller where the stage has no room for that.
 */
export function SessionViewport({ className, style, children }: SessionViewportProps) {
  const session = useSession();
  const snapshot = useSessionSnapshot();
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const keysRef = useRef<HTMLTextAreaElement>(null);
  /** Whether the room for the picture is being changed, as by dragging the window's edge. */
  const [resizing, setResizing] = useState(false);
  const [draggingKind, setDraggingKind] = useState<"os" | "session" | undefined>(undefined);
  const finishResize = useDebouncedCallback(() => setResizing(false), RESIZED_AFTER_MS);
  const stage = useElementSize(stageRef, () => {
    setResizing(true);
    finishResize();
  });

  useEffect(() => {
    const clear = () => setDraggingKind(undefined);
    window.addEventListener("dragend", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("blur", clear);
    };
  }, []);
  const drawn = snapshot.drawn ?? ZERO_SIZE;
  const way = snapshot.picture.way;

  useFork(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const keys = keysRef.current;
    const stageElement = stageRef.current;
    if (video === null || canvas === null || keys === null || stageElement === null) {
      return undefined;
    }
    return session.effect.attach({ video, canvas, keys, stage: stageElement });
  }, [session]);

  const watched = snapshot.targets.find((target) => target.tab === snapshot.selected);
  const shown = watched === undefined ? undefined : way;
  // The picture of another tab, or of this one at another size, comes a moment after the
  // session says which tab is watched and how large it is. Until what is drawn has the
  // shape of what is watched, it keeps its own shape within the place of what is watched:
  // a window that is dragged larger is some sizes ahead of its picture all the while, and
  // a place kept from before the drag would hold each picture that comes to the shape of
  // the first. Its size is not the drawn one's: a picture may have more or fewer pixels to
  // a pixel of its tab from one frame to the next, and one that is sent smaller would be
  // shown smaller, away from where the tab is pressed.
  const agrees = watched !== undefined && drawn.width > 0 && sameShape(drawn, watched);
  const awaited =
    watched !== undefined && drawn.width > 0 && !agrees
      ? `${watched.id} ${watched.width}x${watched.height}`
      : undefined;
  // A picture that does not come is not waited for longer than this.
  const [overdue, setOverdue] = useState<string | undefined>(undefined);
  useFork(() => {
    if (awaited === undefined) {
      return undefined;
    }
    return Effect.sleep(PICTURE_WITHIN_MS).pipe(
      Effect.andThen(Effect.sync(() => setOverdue(awaited))),
    );
  }, [awaited]);
  const settled = awaited === undefined || awaited === overdue;
  const place = watched === undefined ? undefined : pictureBox(stage, watched);
  const box = place === undefined || settled ? place : shapedIn(place, drawn);

  const picture = (visible: boolean): CSSProperties => ({
    display: visible ? "block" : "none",
    flex: "none",
    width: box?.width,
    height: box?.height,
    outline: "none",
    // A touch that drags is the session's pointer, not a scroll of this page.
    touchAction: "none",
    cursor: snapshot.picking ? "crosshair" : snapshot.cursor,
    // While its room changes and until the picture of the new size is there, what is
    // drawn is stretched or stale: softened, it reads as settling and not as broken.
    filter: resizing || !settled ? `blur(${SETTLING_BLUR_PX}px)` : "none",
    transition: `filter ${SETTLING_FADE_MS}ms ease-out`,
  });

  const fileDragKind = (types: readonly string[]): "os" | "session" | undefined =>
    types.includes(SESSION_FILES_MIME) ? "session" : types.includes("Files") ? "os" : undefined;
  // Only show Aperture's fallback drop hint when the remote page explicitly left `dragover`
  // unhandled (`defaultPrevented === false`); pages with their own drop UI render natively.
  const showFallbackDrop = draggingKind !== undefined && snapshot.dragTargetAccepted === false;

  return (
    <div
      ref={stageRef}
      className={className}
      data-aperture-stage=""
      // For whatever stands in for the picture until there is one.
      data-aperture-drawn={drawn.width > 0 ? "" : undefined}
      data-aperture-dropping={showFallbackDrop ? "" : undefined}
      onDragEnter={(event) => {
        const kind = fileDragKind(event.dataTransfer.types);
        if (kind !== undefined) {
          setDraggingKind(kind);
        }
      }}
      onDragOver={(event) => {
        const kind = fileDragKind(event.dataTransfer.types);
        if (kind !== undefined) {
          setDraggingKind(kind);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDraggingKind(undefined);
        }
      }}
      onDrop={() => setDraggingKind(undefined)}
      style={{
        position: "relative",
        display: "flex",
        flex: "1 1 0%",
        minWidth: 0,
        minHeight: 0,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        // A finger that rests on the picture is the page's: a phone would select the text
        // of the workbench around it and offer its own menu for it.
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
        ...style,
      }}
    >
      <video
        ref={videoRef}
        data-aperture-surface="video"
        tabIndex={-1}
        autoPlay
        muted
        playsInline
        style={picture(shown === "video")}
      />
      <canvas
        ref={canvasRef}
        data-aperture-surface="canvas"
        tabIndex={-1}
        style={picture(shown === "frames" || shown === "tiles")}
      />
      <textarea
        ref={keysRef}
        data-aperture-surface="keys"
        aria-label="Keyboard of the session"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        style={{
          position: "absolute",
          left: 0,
          // A phone moves the whole window up to show a field its keyboard would cover;
          // one at the top it leaves where it is, and the workbench gets shorter instead.
          ...(snapshot.phone ? { top: 0 } : { bottom: 0 }),
          width: 1,
          height: 1,
          padding: 0,
          border: 0,
          opacity: 0,
          resize: "none",
          // A phone zooms into a field whose text is smaller than this.
          fontSize: 16,
          // iOS types into no field that cannot be selected.
          userSelect: "text",
          WebkitUserSelect: "text",
        }}
      />
      {children}
      {showFallbackDrop ? (
        <div
          data-aperture-drop-overlay=""
          className="aperture:pointer-events-none aperture:absolute aperture:inset-2 aperture:z-30 aperture:flex aperture:items-start aperture:justify-center aperture:rounded-lg aperture:border-2 aperture:border-dashed aperture:border-primary/60 aperture:bg-primary/5 aperture:pt-4"
        >
          <span className="aperture:rounded-full aperture:border aperture:bg-popover/95 aperture:px-3 aperture:py-1 aperture:text-xs aperture:font-medium aperture:text-popover-foreground aperture:shadow-md aperture:backdrop-blur">
            {draggingKind === "session" ? "Drop to open in tab" : "Drop to upload"}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** Whether two sizes have the same proportions, give or take a pixel's rounding. */
function sameShape(one: Size, other: Size): boolean {
  if (one.height <= 0 || other.height <= 0) {
    return false;
  }
  const ratio = (one.width / one.height) * (other.height / other.width);
  return Math.abs(ratio - 1) < 0.01;
}

/** The largest size of a shape that fits a place. */
function shapedIn(place: Size, shape: Size): Size {
  const scale = Math.min(place.width / shape.width, place.height / shape.height);
  return {
    width: Math.floor(shape.width * scale),
    height: Math.floor(shape.height * scale),
  };
}

/** The place the picture of a target has in a stage: its own size, or smaller to fit. */
export function pictureBox(stage: Size, target: Size): Size {
  if (target.width <= 0 || target.height <= 0) {
    return { width: 0, height: 0 };
  }
  const scale = Math.min(1, stage.width / target.width, stage.height / target.height);
  return {
    width: Math.floor(target.width * scale),
    height: Math.floor(target.height * scale),
  };
}
