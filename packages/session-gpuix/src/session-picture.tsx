import { pictureBox, type Session, type Size } from "@aperture-browser/session-client";
import {
  type EventPayload,
  type ImgInstance,
  type PublicInstance,
  type StyleDesc,
  useGpuixRequired,
} from "@gpuix/react";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Frame } from "./connection.ts";
import { cursorOf } from "./cursor.ts";
import { readFiles } from "./files.ts";
import { makeSessionKeys } from "./keys.ts";
import { videoOf } from "./platform.ts";
import { makeSessionPointer } from "./pointer.ts";

export interface SessionPictureHandle {
  /** Gives the keyboard to the session. */
  readonly focus: () => void;
}

export interface SessionPictureProps {
  readonly ref?: Ref<SessionPictureHandle> | undefined;
  readonly session: Session;
  /**
   * Has the watched tab take the size there is for it, and the pixels of this screen, once
   * that is this member's to say. It does by default.
   */
  readonly fits?: boolean | undefined;
  readonly style?: StyleDesc | undefined;
  /** Hears of a file that was dropped on the picture and could not be read. */
  readonly onUnread?: ((path: string, cause: unknown) => void) | undefined;
  /** Hears of every frame that was shown. */
  readonly onFrame?: ((frame: Omit<Frame, "pixels">) => void) | undefined;
  /** Laid over the picture, such as the connection's state. */
  readonly children?: ReactNode;
}

/**
 * The room there is, in whole pixels of a screen of one or two to a point, and in an even
 * number of them as video has it: so none of the picture's pixels is drawn over two.
 */
const roomOf = ({ width = 0, height = 0 }: EventPayload): Size => ({
  width: Math.floor(width / 2) * 2,
  height: Math.floor(height / 2) * 2,
});

/**
 * A box less than a pixel large, by which the screen's scale is told: gpuix knows it and does
 * not say it, but lays boxes out in whole pixels of the screen. So one side of it is one pixel,
 * in points: the taller one at a scale from 1.5 on, the wider one below that.
 */
const PROBE: StyleDesc = { position: "absolute", top: 0, left: 0, width: 0.51, height: 0.34 };

/** Scales are told in this many parts of 1, which the length of a pixel is not exact to. */
const SCALE_PARTS = 120;

const scaleOf = ({ width = 0, height = 0 }: EventPayload) => {
  const pixel = height > 0 ? height : width;
  return pixel > 0 ? Math.round(SCALE_PARTS / pixel) / SCALE_PARTS : 1;
};

const NOWHERE: Size = { width: 0, height: 0 };

/**
 * The watched tab's picture, and its pointer, wheel, keys and dropped files. The picture is
 * shown at the tab's own size, and smaller where there is no room for that.
 */
export function SessionPicture({
  ref,
  session,
  fits = true,
  style,
  onUnread,
  onFrame,
  children,
}: SessionPictureProps) {
  const renderer = useGpuixRequired();
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const element = useRef<PublicInstance>(null);
  const image = useRef<ImgInstance>(null);
  const origin = useRef({ x: 0, y: 0 });
  const [stage, setStage] = useState(NOWHERE);
  const [scale, setScale] = useState(1);
  const [isDragging, setDragging] = useState(false);
  const shown = useRef(onFrame);
  shown.current = onFrame;

  const pointer = useMemo(
    () => makeSessionPointer({ session, origin: () => origin.current, drags: setDragging }),
    [session],
  );
  const keys = useMemo(() => makeSessionKeys(session), [session]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        if (element.current !== null) {
          renderer.focusElement?.(element.current.id);
        }
      },
    }),
    [renderer],
  );

  const watched = snapshot.targets.find((target) => target.tab === snapshot.selected);
  const { width, height } = watched === undefined ? NOWHERE : pictureBox(stage, watched);
  const x = Math.floor((stage.width - width) / 2);
  const y = Math.floor((stage.height - height) / 2);

  useLayoutEffect(() => {
    if (stage.width > 0 && stage.height > 0) {
      session.setView({ stage, scale, picture: { x, y, width, height } });
    }
  }, [session, stage, scale, x, y, width, height]);
  useEffect(() => () => session.setView(), [session]);

  const settled =
    fits &&
    snapshot.connection.state === "open" &&
    watched !== undefined &&
    snapshot.features.tabs.write &&
    stage.width > 0;
  useEffect(() => {
    if (settled) {
      // The tab may be someone's at work in it: its size waits for this member's turn.
      session.setViewport("fit", { whenFree: true, sharp: true });
    }
  }, [session, settled]);

  useLayoutEffect(() => {
    // An image without a source says so in the place of it, until the first frame.
    image.current?.setImagePixels(1, 1, new Uint8Array(4));
  }, []);
  useEffect(() => {
    let unwatch: (() => void) | undefined;
    const unsubscribe = session.onVideo((stream) => {
      unwatch?.();
      unwatch = videoOf(stream)?.watch((frame) => {
        image.current?.setImagePixels(frame.width, frame.height, frame.pixels, { format: "bgra" });
        shown.current?.(frame);
      });
    });
    return () => {
      unsubscribe();
      unwatch?.();
    };
  }, [session]);

  const gives = snapshot.features.input.write;

  /** It is told where an element is as its size changes, and not as it moves. */
  const locate = () => {
    const bounds = element.current && renderer.getElementBounds?.(element.current.id);
    if (bounds) {
      origin.current = { x: bounds.x, y: bounds.y };
    }
  };

  const drop = async ({ x: atX = 0, y: atY = 0, paths = [] }: EventPayload) => {
    const at = { x: atX - origin.current.x, y: atY - origin.current.y };
    const files = await readFiles(paths, (path, cause) => onUnread?.(path, cause));
    if (files.length > 0) {
      // They are told of as they are dropped: the page sees them come only now.
      session.fileDrag.over(
        at,
        files.map((file) => file.type),
      );
      session.fileDrag.drop(at, files);
    }
  };

  return (
    <div
      ref={element}
      {...(watched === undefined ? {} : { "aria-label": watched.title })}
      tabIndex={0}
      style={{
        position: "relative",
        overflow: "hidden",
        userSelect: "none",
        pointerEvents: "auto",
        keyboardFocusDim: false,
        ...style,
        cursor: cursorOf(snapshot.cursor),
      }}
      onLayout={(event) => {
        origin.current = { x: event.x ?? 0, y: event.y ?? 0 };
        setStage(roomOf(event));
      }}
      onMouseEnter={locate}
      onMouseLeave={pointer.leave}
      onMouseMove={pointer.move}
      onMouseDown={pointer.down}
      onMouseUp={pointer.up}
      onScroll={pointer.wheel}
      onKeyDown={gives ? keys.down : undefined}
      onKeyUp={gives ? keys.up : undefined}
      onBlur={keys.blur}
      onFileDrop={
        gives && snapshot.features.uploads.write ? (event) => void drop(event) : undefined
      }
    >
      <div style={PROBE} onLayout={(event) => setScale(scaleOf(event))} />
      <img
        ref={image}
        objectFit="fill"
        style={{ position: "absolute", left: x, top: y, width, height }}
      />
      {children}
      {isDragging ? (
        <anchored fill="window">
          <div
            style={{ width: "100%", height: "100%" }}
            onMouseMove={pointer.move}
            onMouseUp={pointer.up}
          />
        </anchored>
      ) : null}
    </div>
  );
}
