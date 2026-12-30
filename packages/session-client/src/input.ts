import * as Effect from "effect/Effect";
import { CLIPBOARD_MOST, filesOf, form, png, texts } from "./clipboard.ts";
import { DragPhase, MouseButton, TouchPhase } from "./gen/aperture/live/v1/live_pb.ts";
import { KEY, KEYS, type Keyboard, US } from "./keys.ts";
import type { ClipboardForm, PictureWay } from "./model.ts";
import type { Outgoing } from "./socket.ts";

/** The elements a session is shown in and takes input from. */
export interface Surfaces {
  /** Shows the picture while it comes as video. */
  readonly video: HTMLVideoElement;
  /** Shows the picture while it comes as frames or as tiles. */
  readonly canvas: HTMLCanvasElement;
  /** Takes the keyboard without showing: what is typed into it goes to the session. */
  readonly keys: HTMLTextAreaElement;
  /** What the picture is laid out in, whose size a fitted viewport follows. */
  readonly stage: HTMLElement;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Custom MIME type for dragging already-present session files (`uploads/...`, `downloads/...`). */
export const SESSION_FILES_MIME = "application/x-aperture-session-files";

let activeSessionFiles: readonly string[] | undefined;

/**
 * Records the session file paths being dragged out of the Files panel so `dragenter`
 * can start a live compositor drag before `dataTransfer.getData` is readable on `drop`.
 */
export const setDraggedSessionFiles = (paths: readonly string[] | undefined) => {
  activeSessionFiles = paths === undefined || paths.length === 0 ? undefined : [...paths];
};

const previewFileTypesOf = (carried: DataTransfer): string[] => {
  const types: string[] = [];
  for (const item of Array.from(carried.items)) {
    if (item.kind === "file") {
      types.push(item.type);
    }
  }
  if (types.length === 0 && carried.types.includes("Files")) {
    types.push("");
  }
  return types;
};

const TEXT_ENCODER = new TextEncoder();
const DRAG_MOVE_INTERVAL_MS = 25;
const DRAG_SETTLE_MOVES = 4;
const DRAG_SETTLE_INTERVAL_MS = 50;
// Sites like Discord clear their drag overlay if no `dragover` arrives for ~1 s.
const DRAG_KEEPALIVE_INTERVAL_MS = 250;

/** Parses session-relative file paths carried by a drag from the Files panel. */
export const sessionFilesOf = (carried: DataTransfer): string[] => {
  const raw = carried.getData(SESSION_FILES_MIME);
  if (raw === "") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
};

/** Sets a dropEffect compatible with the source's effectAllowed so browsers accept the drop. */
const acceptDrop = (event: DragEvent) => {
  event.preventDefault();
  const carried = event.dataTransfer;
  if (carried === null) {
    return;
  }
  const allowed = carried.effectAllowed;
  if (allowed === "move") {
    carried.dropEffect = "move";
  } else if (allowed === "link") {
    carried.dropEffect = "link";
  } else if (allowed !== "none") {
    carried.dropEffect = "copy";
  }
};

/** What the wiring needs of the session it wires. */
export interface Wiring {
  readonly isolated?: boolean;
  readonly send: (message: Outgoing) => void;
  readonly keyboard: Keyboard;
  readonly way: () => PictureWay;
  /** The size of the watched target in logical pixels, which positions are in. */
  readonly watched: () => Size | undefined;
  /** Puts files into the session and gives the form that names them there. */
  readonly listed: (
    files: readonly File[],
    options?: {
      readonly signal?: AbortSignal;
      readonly cancel?: () => void;
      readonly escToCancel?: boolean;
    },
  ) => Promise<ClipboardForm>;
  /** Builds a `text/uri-list` form for files already in the session (`uploads/...`, `downloads/...`). */
  readonly sessionFiles: (paths: readonly string[]) => ClipboardForm;
  /** Whether the watched page accepted the active drag (`undefined` when unknown). */
  readonly dragTargetAccepted: () => boolean | undefined;
  /** Currently watched tab number, so a held drop upload cancels if the user switches tabs. */
  readonly watchedTab: () => number | undefined;
  /** The right button went down at a place, where a menu the session reports is shown. */
  readonly menuAt: (at: Point) => void;
  readonly dismissMenu: () => void;
  /** A finger moved the page by this much, in the target's pixels, or flung it on. */
  readonly dragged: (by: Point) => void;
  /** Fingers go into the tab as on a touchscreen, and not as the pointer and the wheel. */
  readonly touchscreen: () => boolean;
  /** The stage has another size. */
  readonly resized: () => void;
  readonly failed: (what: string, cause: unknown) => void;
}

/** `MouseEvent.button` to the protocol's buttons. */
const BUTTONS = [
  MouseButton.LEFT,
  MouseButton.MIDDLE,
  MouseButton.RIGHT,
  MouseButton.BACK,
  MouseButton.FORWARD,
];

/** How long the stage has to keep a size before the viewport follows it. */
const RESIZE_SETTLES_MS = 200;

/** Pixels and lines of a wheel to a notch of it. */
const NOTCH = { pixels: 100, lines: 3 };

/** How far a finger may stray, in pixels here, and still be a tap and not a drag. */
const TAP_SLOP = 10;
/** How long a finger rests in place before it is a press of the right button. */
const LONG_PRESS_MS = 500;
/** What a page that was flung keeps of its speed after each millisecond, and where it stops. */
const FLING = { keeps: 0.996, least: 0.05, stops: 0.01 };

/**
 * The part of an element's box its picture covers. An element whose box has not the
 * picture's proportions shows it whole and centred when it is told to contain it, as a
 * `video` is unless told otherwise.
 */
const covered = (view: HTMLElement, picture: Size) => {
  const box = view.getBoundingClientRect();
  const fit = getComputedStyle(view).objectFit;
  const contains = fit === "contain" || fit === "scale-down";
  if (!contains || picture.width === 0 || picture.height === 0) {
    return box;
  }
  const most = fit === "scale-down" ? 1 : Number.POSITIVE_INFINITY;
  const scale = Math.min(box.width / picture.width, box.height / picture.height, most);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
};

/**
 * Wires the pointer, the wheel, the keyboard, input methods, the clipboard and dragging
 * of the surfaces to a session. Closing the scope unwires them and releases the keys
 * that are held.
 */
export const wire = Effect.fn("Input.wire")(function* (surfaces: Surfaces, wiring: Wiring) {
  const { video, canvas, keys, stage } = surfaces;
  const { send, keyboard } = wiring;
  const wired = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.sync(() => {
        controller.abort();
        keyboard.releaseAll();
      }),
  );
  const { signal } = wired;

  // Positions are in the target's own pixels, whatever size the picture is shown at.
  const position = (
    event: { readonly clientX: number; readonly clientY: number },
    options?: { readonly clamp?: boolean },
  ) => {
    const shows = wiring.way() === "video";
    const picture = shows
      ? { width: video.videoWidth, height: video.videoHeight }
      : { width: canvas.width, height: canvas.height };
    const box = covered(shows ? video : canvas, picture);
    // The picture may have more pixels than the target has logical ones.
    const { width, height } = wiring.watched() ?? picture;
    if (box.width === 0 || box.height === 0 || width === 0 || height === 0) {
      return undefined;
    }
    const rawX = (event.clientX - box.left) * (width / box.width);
    const rawY = (event.clientY - box.top) * (height / box.height);
    if (options?.clamp === true) {
      return {
        x: Math.min(Math.max(rawX, 0), width - 1),
        y: Math.min(Math.max(rawY, 0), height - 1),
      };
    }
    return { x: rawX, y: rawY };
  };

  const focus = () => keys.focus({ preventScroll: true });

  const capturePointer = (surface: HTMLElement, pointerId: number) => {
    try {
      surface.setPointerCapture(pointerId);
    } catch {
      // Synthetic pointer events have no active pointer to capture.
    }
  };

  const button = (surface: HTMLElement, pressed: boolean) => (event: PointerEvent) => {
    focus();
    keyboard.settle(event);
    if (pressed) {
      wiring.dismissMenu();
      capturePointer(surface, event.pointerId);
    }
    if (event.button === 2) {
      wiring.menuAt({ x: event.clientX, y: event.clientY });
    }
    const at = position(event);
    const pressedButton = BUTTONS[event.button];
    if (at !== undefined && pressedButton !== undefined) {
      send({ case: "pointerButton", value: { ...at, button: pressedButton, pressed } });
    }
    event.preventDefault();
  };

  /**
   * A finger is no mouse: it has no buttons and nothing to turn. One that is put down and
   * lifted in place is a click of the left button; one that rests is a click of the right;
   * one that moves turns the wheel, so that the page scrolls under it as a page under a
   * finger does, and goes on for a while when it is flung. More fingers move the page as
   * one does: nothing is pressed while they are down.
   */
  const touches = (surface: HTMLElement) => {
    const fingers = new Map<number, { clientX: number; clientY: number }>();
    let gesture:
      | {
          kind: "tap" | "scroll" | "held";
          /** Where it began, here and in the page: the page scrolls what is there. */
          readonly began: { readonly clientX: number; readonly clientY: number };
          readonly at: Point;
          /** The middle of the fingers when they were last looked at. */
          middle: Point | undefined;
          moved: number;
          speed: Point;
        }
      | undefined;
    let resting: ReturnType<typeof setTimeout> | undefined;
    let flung: number | undefined;

    const still = () => {
      clearTimeout(resting);
      if (flung !== undefined) {
        cancelAnimationFrame(flung);
        flung = undefined;
      }
    };
    signal.addEventListener("abort", still);

    /** The middle of the fingers, in the target's pixels. */
    const middle = () => {
      let clientX = 0;
      let clientY = 0;
      for (const finger of fingers.values()) {
        clientX += finger.clientX / fingers.size;
        clientY += finger.clientY / fingers.size;
      }
      return position({ clientX, clientY });
    };

    const click = (at: Point, pressedButton: MouseButton) => {
      send({ case: "pointerMotion", value: at });
      send({ case: "pointerButton", value: { ...at, button: pressedButton, pressed: true } });
      send({ case: "pointerButton", value: { ...at, button: pressedButton, pressed: false } });
    };

    const scroll = (at: Point, by: Point) => {
      send({
        case: "pointerScroll",
        value: { ...at, dx: by.x / NOTCH.pixels, dy: by.y / NOTCH.pixels },
      });
      wiring.dragged(by);
    };

    const fling = (at: Point, speed: Point) => {
      let before = performance.now();
      let going = speed;
      const step = (now: number) => {
        const elapsed = Math.min(now - before, 50);
        before = now;
        const kept = FLING.keeps ** elapsed;
        going = { x: going.x * kept, y: going.y * kept };
        if (Math.hypot(going.x, going.y) < FLING.stops) {
          flung = undefined;
          return;
        }
        scroll(at, { x: going.x * elapsed, y: going.y * elapsed });
        flung = requestAnimationFrame(step);
      };
      flung = requestAnimationFrame(step);
    };

    const down = (event: PointerEvent) => {
      event.preventDefault();
      still();
      wiring.dismissMenu();
      capturePointer(surface, event.pointerId);
      fingers.set(event.pointerId, event);
      const at = position(event);
      if (fingers.size > 1 || at === undefined) {
        if (gesture !== undefined) {
          gesture.kind = gesture.kind === "held" ? "held" : "scroll";
          gesture.middle = undefined;
        }
        return;
      }
      const began = { clientX: event.clientX, clientY: event.clientY };
      gesture = { kind: "tap", began, at, middle: at, moved: 0, speed: { x: 0, y: 0 } };
      // The page shows what is under the finger as under a pointer.
      send({ case: "pointerMotion", value: at });
      resting = setTimeout(() => {
        if (gesture?.kind === "tap") {
          gesture.kind = "held";
          wiring.menuAt({ x: began.clientX, y: began.clientY });
          click(at, MouseButton.RIGHT);
        }
      }, LONG_PRESS_MS);
    };

    const move = (event: PointerEvent) => {
      if (gesture === undefined || !fingers.has(event.pointerId)) {
        return;
      }
      fingers.set(event.pointerId, event);
      if (gesture.kind === "tap") {
        const strayed = Math.hypot(
          event.clientX - gesture.began.clientX,
          event.clientY - gesture.began.clientY,
        );
        if (strayed <= TAP_SLOP) {
          return;
        }
        clearTimeout(resting);
        gesture.kind = "scroll";
        gesture.middle = undefined;
      }
      if (gesture.kind !== "scroll") {
        return;
      }
      const now = middle();
      const before = gesture.middle;
      gesture.middle = now;
      if (now === undefined || before === undefined) {
        gesture.moved = event.timeStamp;
        return;
      }
      // The page goes with the finger: what the wheel turns by is the other way.
      const by = { x: before.x - now.x, y: before.y - now.y };
      scroll(gesture.at, by);
      const elapsed = Math.max(event.timeStamp - gesture.moved, 1);
      gesture.moved = event.timeStamp;
      // Evened out over the last moves: the last one alone is no measure of a fling.
      gesture.speed = {
        x: gesture.speed.x * 0.6 + (by.x / elapsed) * 0.4,
        y: gesture.speed.y * 0.6 + (by.y / elapsed) * 0.4,
      };
    };

    const up = (lifted: boolean) => (event: PointerEvent) => {
      if (!fingers.delete(event.pointerId) || gesture === undefined) {
        return;
      }
      event.preventDefault();
      if (fingers.size > 0) {
        gesture.middle = undefined;
        return;
      }
      clearTimeout(resting);
      const ended = gesture;
      gesture = undefined;
      if (!lifted) {
        return;
      }
      if (ended.kind === "tap") {
        click(ended.at, MouseButton.LEFT);
      } else if (
        ended.kind === "scroll" &&
        event.timeStamp - ended.moved < 100 &&
        Math.hypot(ended.speed.x, ended.speed.y) > FLING.least
      ) {
        fling(ended.at, ended.speed);
      }
    };

    return { down, move, up: up(true), cancel: up(false) };
  };

  /**
   * Fingers as a touchscreen's, where the session takes them: the browser scrolls, flings,
   * zooms and presses by them as under fingers of its own. A finger that rests still has
   * the page's menu shown where it is, and one alone that moves tells the page moved.
   */
  const touchscreen = (surface: HTMLElement) => {
    /**
     * The fingers that are down, each by the slot the session knows it by: the smallest
     * one free. A browser's own ids are no slots: Safari's are as large as it likes.
     */
    const fingers = new Map<
      number,
      { readonly slot: number; readonly clientX: number; readonly clientY: number }
    >();
    let resting:
      | { readonly timer: ReturnType<typeof setTimeout>; readonly began: PointerEvent }
      | undefined;
    const still = () => {
      clearTimeout(resting?.timer);
      resting = undefined;
    };
    signal.addEventListener("abort", still);

    const freeSlot = () => {
      const taken = new Set([...fingers.values()].map((finger) => finger.slot));
      let slot = 0;
      while (taken.has(slot)) {
        slot += 1;
      }
      return slot;
    };

    const tell = (slot: number, phase: TouchPhase, at: Point | undefined) => {
      send({ case: "touch", value: { id: slot, phase, ...(at ?? { x: 0, y: 0 }) } });
    };

    const down = (event: PointerEvent) => {
      event.preventDefault();
      still();
      const at = position(event);
      if (at === undefined) {
        return;
      }
      wiring.dismissMenu();
      capturePointer(surface, event.pointerId);
      const slot = freeSlot();
      fingers.set(event.pointerId, { slot, clientX: event.clientX, clientY: event.clientY });
      tell(slot, TouchPhase.DOWN, at);
      if (fingers.size === 1) {
        const began = { x: event.clientX, y: event.clientY };
        resting = { timer: setTimeout(() => wiring.menuAt(began), LONG_PRESS_MS), began: event };
      }
    };

    const move = (event: PointerEvent) => {
      const before = fingers.get(event.pointerId);
      if (before === undefined) {
        return;
      }
      fingers.set(event.pointerId, {
        slot: before.slot,
        clientX: event.clientX,
        clientY: event.clientY,
      });
      const at = position(event);
      tell(before.slot, TouchPhase.MOVE, at);
      if (resting !== undefined) {
        const strayed = Math.hypot(
          event.clientX - resting.began.clientX,
          event.clientY - resting.began.clientY,
        );
        if (fingers.size > 1 || strayed > TAP_SLOP) {
          still();
        }
      }
      const from = position(before);
      if (fingers.size === 1 && from !== undefined && at !== undefined) {
        // The page goes with the finger: it was moved the other way.
        wiring.dragged({ x: from.x - at.x, y: from.y - at.y });
      }
    };

    const up = (event: PointerEvent) => {
      const finger = fingers.get(event.pointerId);
      if (finger === undefined) {
        return;
      }
      fingers.delete(event.pointerId);
      event.preventDefault();
      still();
      tell(finger.slot, TouchPhase.UP, undefined);
    };

    // A finger the browser here stops following takes all the others with it.
    const cancel = (event: PointerEvent) => {
      if (!fingers.has(event.pointerId)) {
        return;
      }
      fingers.clear();
      still();
      tell(0, TouchPhase.CANCEL, undefined);
    };

    return { down, move, up, cancel };
  };

  const dropped = async (
    at: Point,
    existing: readonly string[],
    files: readonly File[],
    carried: readonly ClipboardForm[],
  ) => {
    const forms =
      existing.length > 0
        ? [wiring.sessionFiles(existing)]
        : files.length > 0
          ? [await wiring.listed(files)]
          : carried;
    if (forms.length > 0) {
      send({ case: "drop", value: { ...at, content: { forms: [...forms] } } });
    }
  };

  const pictures: HTMLElement[] = [video, canvas];
  for (const surface of pictures) {
    const asPointer = touches(surface);
    const asTouch = touchscreen(surface);
    const finger = () => (wiring.touchscreen() ? asTouch : asPointer);
    const byFinger = (event: PointerEvent) => event.pointerType === "touch";
    const pressed = button(surface, true);
    const released = button(surface, false);
    surface.addEventListener(
      "pointermove",
      (event) => {
        if (pendingPreviewDrop !== undefined) {
          return;
        }
        if (byFinger(event)) {
          finger().move(event);
          return;
        }
        const at = position(event);
        if (at !== undefined) {
          send({ case: "pointerMotion", value: at });
        }
      },
      { signal },
    );
    surface.addEventListener(
      "pointerleave",
      () => {
        if (pendingPreviewDrop !== undefined) {
          return;
        }
        send({ case: "pointerLeave", value: {} });
      },
      { signal },
    );
    surface.addEventListener(
      "pointerdown",
      (event) => {
        if (pendingPreviewDrop !== undefined) {
          event.preventDefault();
          return;
        }
        if (byFinger(event)) {
          finger().down(event);
        } else {
          pressed(event);
        }
      },
      { signal },
    );
    surface.addEventListener(
      "pointerup",
      (event) => {
        if (pendingPreviewDrop !== undefined) {
          event.preventDefault();
          return;
        }
        if (byFinger(event)) {
          finger().up(event);
        } else {
          released(event);
        }
      },
      { signal },
    );
    surface.addEventListener(
      "pointercancel",
      (event) => (byFinger(event) ? finger().cancel(event) : undefined),
      { signal },
    );
    surface.addEventListener("contextmenu", (event) => event.preventDefault(), { signal });
    surface.addEventListener(
      "wheel",
      (event) => {
        if (pendingPreviewDrop !== undefined) {
          event.preventDefault();
          return;
        }
        keyboard.settle(event);
        const at = position(event);
        const notch = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? NOTCH.pixels : NOTCH.lines;
        if (at !== undefined) {
          const scrolled = { ...at, dx: event.deltaX / notch, dy: event.deltaY / notch };
          send({ case: "pointerScroll", value: scrolled });
        }
        event.preventDefault();
      },
      { passive: false, signal },
    );
  }
  const transfers = wiring.isolated ? AbortSignal.abort() : signal;
  // Accept drops anywhere on the viewport stage (video, canvas, or letterbox around it) and
  // stream live drag hover into the compositor so remote pages show their own drop previews.
  let liveDrag:
    | {
        readonly kind: "session" | "os" | "text";
        moves: number;
        lastSent: number;
        lastX: number;
        lastY: number;
      }
    | undefined;

  let pendingPreviewDrop:
    | {
        cancelled: boolean;
        readonly cancel: () => void;
      }
    | undefined;

  const cancelPendingPreviewDrop = () => {
    pendingPreviewDrop?.cancel();
  };

  const endLiveDrag = () => {
    if (liveDrag === undefined) {
      return;
    }
    liveDrag = undefined;
    send({ case: "drag", value: { phase: DragPhase.LEAVE, x: 0, y: 0 } });
  };

  const enterLiveDrag = (event: DragEvent) => {
    cancelPendingPreviewDrop();
    const carried = event.dataTransfer;
    const at = position(event, { clamp: true });
    if (carried === null || at === undefined) {
      return;
    }
    const now = performance.now();
    if (carried.types.includes(SESSION_FILES_MIME) && activeSessionFiles !== undefined) {
      liveDrag = { kind: "session", moves: 0, lastSent: now, lastX: at.x, lastY: at.y };
      send({
        case: "drag",
        value: {
          phase: DragPhase.ENTER,
          ...at,
          content: { forms: [wiring.sessionFiles(activeSessionFiles)] },
        },
      });
      return;
    }
    if (carried.types.includes("Files")) {
      const previewFileTypes = previewFileTypesOf(carried);
      if (previewFileTypes.length === 0) {
        return;
      }
      liveDrag = { kind: "os", moves: 0, lastSent: now, lastX: at.x, lastY: at.y };
      send({
        case: "drag",
        value: { phase: DragPhase.ENTER, ...at, previewFileTypes },
      });
      return;
    }
    if (carried.types.includes("text/plain") || carried.types.includes("text/uri-list")) {
      liveDrag = { kind: "text", moves: 0, lastSent: now, lastX: at.x, lastY: at.y };
      send({
        case: "drag",
        value: {
          phase: DragPhase.ENTER,
          ...at,
          content: { forms: [{ type: "text/plain", data: TEXT_ENCODER.encode(" ") }] },
        },
      });
    }
  };

  const moveLiveDrag = (event: DragEvent) => {
    if (liveDrag === undefined) {
      enterLiveDrag(event);
      return;
    }
    const at = position(event, { clamp: true });
    if (at === undefined) {
      return;
    }
    const now = performance.now();
    const moved = Math.abs(at.x - liveDrag.lastX) >= 0.5 || Math.abs(at.y - liveDrag.lastY) >= 0.5;
    if (moved) {
      if (now - liveDrag.lastSent < DRAG_MOVE_INTERVAL_MS) {
        return;
      }
      liveDrag.moves += 1;
      liveDrag.lastSent = now;
      liveDrag.lastX = at.x;
      liveDrag.lastY = at.y;
      send({ case: "drag", value: { phase: DragPhase.MOVE, ...at } });
      return;
    }
    // Even when the pointer pauses, pulse a nudged motion rapidly while settling and then
    // periodically as a keepalive so sites with dragover inactivity timers (e.g. Discord's
    // 1 s `dragOverTimeout`) keep their drop overlay open.
    const interval =
      liveDrag.moves < DRAG_SETTLE_MOVES ? DRAG_SETTLE_INTERVAL_MS : DRAG_KEEPALIVE_INTERVAL_MS;
    if (now - liveDrag.lastSent >= interval) {
      liveDrag.moves += 1;
      liveDrag.lastSent = now;
      const width = wiring.watched()?.width ?? 0;
      const nudge = liveDrag.moves % 2 === 1 ? (at.x + 1 < width ? 1 : -1) : 0;
      send({
        case: "drag",
        value: { phase: DragPhase.MOVE, x: Math.max(0, at.x + nudge), y: at.y },
      });
    }
  };

  signal.addEventListener("abort", () => {
    cancelPendingPreviewDrop();
    endLiveDrag();
  });
  stage.addEventListener(
    "dragenter",
    (event) => {
      acceptDrop(event);
      if (liveDrag === undefined) {
        enterLiveDrag(event);
      } else {
        moveLiveDrag(event);
      }
    },
    { signal: transfers },
  );
  stage.addEventListener(
    "dragover",
    (event) => {
      acceptDrop(event);
      moveLiveDrag(event);
    },
    { signal: transfers },
  );
  stage.addEventListener(
    "dragleave",
    (event) => {
      if (!stage.contains(event.relatedTarget as Node | null)) {
        endLiveDrag();
      }
    },
    { signal: transfers },
  );
  window.addEventListener(
    "dragend",
    () => {
      activeSessionFiles = undefined;
      endLiveDrag();
    },
    { signal: transfers },
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && pendingPreviewDrop !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        cancelPendingPreviewDrop();
      }
    },
    { capture: true, signal: transfers },
  );
  stage.addEventListener(
    "drop",
    (event) => {
      event.preventDefault();
      const at = position(event, { clamp: true });
      // What a drag carries is there to read only while its event is handled.
      const carried = event.dataTransfer;
      const active = liveDrag;
      liveDrag = undefined;
      if (at === undefined || carried === null) {
        activeSessionFiles = undefined;
        if (active !== undefined) {
          send({ case: "drag", value: { phase: DragPhase.LEAVE, x: 0, y: 0 } });
        }
        return;
      }
      const existing = sessionFilesOf(carried);
      if (active?.kind === "session" && existing.length > 0) {
        activeSessionFiles = undefined;
        send({ case: "drag", value: { phase: DragPhase.DROP, ...at } });
        return;
      }
      activeSessionFiles = undefined;
      const files = existing.length === 0 ? filesOf(carried) : [];
      if (active?.kind === "os" && files.length > 0) {
        if (wiring.dragTargetAccepted() === false) {
          // The page does not accept drops: release the preview grab immediately and upload
          // straight to Uploads in the background without blocking page interaction.
          send({ case: "drag", value: { phase: DragPhase.LEAVE, x: 0, y: 0 } });
          const abort = new AbortController();
          wiring
            .listed(files, {
              signal: abort.signal,
              cancel: () => abort.abort(),
              escToCancel: false,
            })
            .catch((cause: unknown) => {
              if (!abort.signal.aborted) {
                wiring.failed("an upload", cause);
              }
            });
          return;
        }
        // Hold the live preview drag open while uploading so the page's drop overlay stays
        // up and receives the real files in a single gesture without closing and reopening.
        // Keep pulsing nudged `MOVE` heartbeats during the upload so dragover inactivity
        // timers (like Discord's 1 s timeout) and the tab lease stay alive until drop.
        cancelPendingPreviewDrop();
        const abort = new AbortController();
        let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
        let resolveSettle: (() => void) | undefined;
        const pending = {
          cancelled: false,
          stopHeartbeat: () => {
            clearTimeout(heartbeatTimer);
            heartbeatTimer = undefined;
            resolveSettle?.();
            resolveSettle = undefined;
          },
          cancel: () => {
            if (pending.cancelled) {
              return;
            }
            pending.cancelled = true;
            pending.stopHeartbeat();
            abort.abort();
            if (pendingPreviewDrop === pending) {
              pendingPreviewDrop = undefined;
            }
            send({ case: "drag", value: { phase: DragPhase.LEAVE, x: 0, y: 0 } });
          },
        };
        pendingPreviewDrop = pending;
        const remaining = Math.max(0, DRAG_SETTLE_MOVES - active.moves);
        let step = 0;
        const width = wiring.watched()?.width ?? 0;
        const settled =
          remaining === 0
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                resolveSettle = resolve;
              });
        const startedTab = wiring.watchedTab();
        const scheduleHeartbeat = (delay: number) => {
          heartbeatTimer = setTimeout(() => {
            if (pending.cancelled) {
              return;
            }
            if (wiring.watchedTab() !== startedTab) {
              pending.cancel();
              return;
            }
            step += 1;
            const nudge = step % 2 === 1 ? (at.x + 1 < width ? 1 : -1) : 0;
            send({
              case: "drag",
              value: { phase: DragPhase.MOVE, x: Math.max(0, at.x + nudge), y: at.y },
            });
            if (step === remaining && resolveSettle !== undefined) {
              const finish = resolveSettle;
              resolveSettle = undefined;
              setTimeout(finish, DRAG_SETTLE_INTERVAL_MS);
            }
            scheduleHeartbeat(
              step < remaining ? DRAG_SETTLE_INTERVAL_MS : DRAG_KEEPALIVE_INTERVAL_MS,
            );
          }, delay);
        };
        scheduleHeartbeat(remaining > 0 ? DRAG_SETTLE_INTERVAL_MS : DRAG_KEEPALIVE_INTERVAL_MS);
        Promise.all([
          wiring.listed(files, {
            signal: abort.signal,
            cancel: pending.cancel,
            escToCancel: true,
          }),
          settled,
        ]).then(
          ([uploadedForm]) => {
            if (pending.cancelled) {
              return;
            }
            pending.stopHeartbeat();
            if (pendingPreviewDrop === pending) {
              pendingPreviewDrop = undefined;
            }
            if (wiring.watchedTab() !== startedTab) {
              send({ case: "drag", value: { phase: DragPhase.LEAVE, x: 0, y: 0 } });
              return;
            }
            send({
              case: "drag",
              value: { phase: DragPhase.DROP, ...at, content: { forms: [uploadedForm] } },
            });
          },
          (cause: unknown) => {
            if (pending.cancelled) {
              return;
            }
            pending.cancel();
            wiring.failed("a drop", cause);
          },
        );
        return;
      }
      if (active !== undefined) {
        send({ case: "drag", value: { phase: DragPhase.LEAVE, x: 0, y: 0 } });
      }
      dropped(at, existing, files, texts(carried)).catch((cause: unknown) =>
        wiring.failed("a drop", cause),
      );
    },
    { signal: transfers },
  );

  // The keyboard. A key goes as the physical key it is where the session's keyboard, a US
  // one, writes the same with it, so that it is held and released as here; a key that
  // writes something else here goes as the text it writes, and so does all that a phone's
  // keyboard or an input method enters.
  const text = (written: string, composing = false) =>
    send({ case: "text", value: { text: written, composing } });

  // A phone's keyboard deletes only what there is to delete.
  const rest = () => {
    keys.value = " ";
  };
  rest();

  keys.addEventListener(
    "keydown",
    (event) => {
      if (pendingPreviewDrop !== undefined) {
        event.preventDefault();
        return;
      }
      keyboard.settle(event);
      if (event.key === "Escape") {
        wiring.dismissMenu();
      }
      // Composing, or a key of a phone's keyboard, which tells no key but 229: the text
      // comes of it.
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      const code = KEYS[event.code];
      // Caps Lock here is not the session's to toggle: a Mac switches the layout with it
      // and leaves the lock off. What a key writes with the lock on here goes as that text.
      if (code === undefined || event.code === "CapsLock") {
        return;
      }
      const shortcut = event.ctrlKey || event.metaKey;
      // Pasting comes with what there is to paste.
      if (shortcut && event.code === "KeyV") {
        return;
      }
      if (event.metaKey && event.code.startsWith("Key")) {
        keyboard.chord(code);
        event.preventDefault();
        return;
      }
      const written = Array.from(event.key).length === 1 && !shortcut ? event.key : undefined;
      const same = US[event.code]?.[event.shiftKey ? 1 : 0] === written;
      if (written === undefined || same) {
        keyboard.press(code, true);
      } else {
        text(written);
      }
      event.preventDefault();
    },
    { signal },
  );
  keys.addEventListener(
    "keyup",
    (event) => {
      if (pendingPreviewDrop !== undefined) {
        event.preventDefault();
        return;
      }
      keyboard.settle(event);
      const code = KEYS[event.code];
      if (code !== undefined) {
        keyboard.press(code, false);
      }
      event.preventDefault();
    },
    { signal },
  );
  // A key let go where this page is not focused comes up nowhere here. The field loses
  // the focus with the window, but no blur tells that it was taken out of the page.
  keys.addEventListener("blur", () => keyboard.releaseAll(), { signal });
  window.addEventListener(
    "blur",
    () => {
      keyboard.releaseAll();
      endLiveDrag();
    },
    { signal },
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        keyboard.releaseAll();
      }
    },
    { signal },
  );
  keys.addEventListener("compositionupdate", (event) => text(event.data, true), { signal });
  keys.addEventListener(
    "compositionend",
    (event) => {
      text(event.data);
      rest();
    },
    { signal },
  );
  keys.addEventListener(
    "beforeinput",
    (event) => {
      if (pendingPreviewDrop !== undefined) {
        event.preventDefault();
        return;
      }
      if (event.isComposing || /Composition/u.test(event.inputType)) {
        return;
      }
      event.preventDefault();
      if (/^insert(?:Text|ReplacementText)$/u.test(event.inputType) && event.data) {
        text(event.data);
      }
      if (/^insert(?:LineBreak|Paragraph)$/u.test(event.inputType)) {
        keyboard.tap(KEY.enter);
      }
      if (event.inputType === "deleteContentBackward") {
        keyboard.tap(KEY.backspace);
      }
      if (event.inputType === "deleteContentForward") {
        keyboard.tap(KEY.delete);
      }
    },
    { signal },
  );
  keys.addEventListener("input", rest, { signal });

  // The session gets what is pasted here, then the keys that paste there.
  const pasted = async (carried: readonly ClipboardForm[], files: readonly File[]) => {
    const forms = [...carried];
    const [only] = files;
    // One picture is pasted as a picture, which more pages take than take a file; if it
    // cannot be drawn as a PNG or would exceed the clipboard limit, upload it as a file
    // instead so the paste still reaches the page.
    const picture = files.length === 1 && only?.type.startsWith("image/") ? only : undefined;
    if (picture !== undefined) {
      let inline: ClipboardForm | undefined;
      try {
        const candidate = await form("image/png", await png(picture));
        const total =
          forms.reduce((sum, one) => sum + one.data.byteLength, 0) + candidate.data.byteLength;
        if (total <= CLIPBOARD_MOST) {
          inline = candidate;
        }
      } catch {
        // Unsupported image format (e.g. HEIC/TIFF): fall back to uploading the file.
      }
      forms.push(inline ?? (await wiring.listed(files)));
    } else if (files.length > 0) {
      forms.push(await wiring.listed(files));
    }
    if (forms.length === 0) {
      return;
    }
    send({ case: "clipboard", value: { forms } });
    keyboard.paste();
  };
  const editableTarget = (event: Event) =>
    event.composedPath().some((node) => {
      if (node === keys || !(node instanceof Element)) {
        return false;
      }
      if (node.matches("input, textarea, select, [role='dialog'], [role='alertdialog']")) {
        return true;
      }
      return node instanceof HTMLElement && node.isContentEditable;
    });
  const handlePaste = (event: ClipboardEvent) => {
    if (event.defaultPrevented) {
      return;
    }
    const carried = event.clipboardData;
    if (carried === null) {
      return;
    }
    event.preventDefault();
    if (wiring.isolated) {
      keyboard.paste();
      return;
    }
    pasted(texts(carried), filesOf(carried)).catch((cause: unknown) =>
      wiring.failed("a paste", cause),
    );
  };
  keys.addEventListener("paste", handlePaste, { signal });
  // Pressing Ctrl/Cmd+V right after opening the session or clicking a tab or toolbar
  // button fires `paste` on the focused non-editable element rather than `keys`.
  window.addEventListener(
    "paste",
    (event) => {
      if (
        event.defaultPrevented ||
        !stage.isConnected ||
        stage.getClientRects().length === 0 ||
        editableTarget(event)
      ) {
        return;
      }
      handlePaste(event);
    },
    { signal: transfers },
  );

  if (typeof ResizeObserver !== "undefined") {
    let settling: ReturnType<typeof setTimeout> | undefined;
    const sizes = new ResizeObserver(() => {
      clearTimeout(settling);
      settling = setTimeout(wiring.resized, RESIZE_SETTLES_MS);
    });
    sizes.observe(stage);
    signal.addEventListener("abort", () => {
      clearTimeout(settling);
      sizes.disconnect();
    });
  }
});
