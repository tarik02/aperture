import * as Effect from "effect/Effect";
import { makeActs, type PointerButton } from "./acts.ts";
import { CLIPBOARD_MOST, filesOf, form, png, texts } from "./clipboard.ts";
import type { FingerPhase } from "./fingers.ts";
import { DragPhase } from "./gen/aperture/live/v1/live_pb.ts";
import type { Keyboard } from "./keys.ts";
import type { ClipboardForm, PictureWay, Point, Size } from "./model.ts";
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

/** The buttons by `MouseEvent.button`. */
const BUTTONS: readonly PointerButton[] = ["left", "middle", "right", "back", "forward"];

/** How long the stage has to keep a size before the viewport follows it. */
export const RESIZE_SETTLES_MS = 200;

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
    (controller) => Effect.sync(() => controller.abort()),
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

  const acts = yield* Effect.acquireRelease(
    Effect.sync(() =>
      makeActs({
        send,
        keyboard,
        position: ({ x, y }) => position({ clientX: x, clientY: y }),
        // The surfaces tell only of what begins on them, and they are the picture.
        over: () => true,
        menuAt: wiring.menuAt,
        dismissMenu: wiring.dismissMenu,
        dragged: wiring.dragged,
        touchscreen: wiring.touchscreen,
      }),
    ),
    (made) => Effect.sync(made.end),
  );

  const placeOf = (event: MouseEvent): Point => ({ x: event.clientX, y: event.clientY });

  const button = (surface: HTMLElement, pressed: boolean) => (event: PointerEvent) => {
    focus();
    if (pressed) {
      capturePointer(surface, event.pointerId);
    }
    const which = BUTTONS[event.button];
    if (which !== undefined) {
      acts.button(placeOf(event), which, pressed, event);
    }
    event.preventDefault();
  };

  const finger = (phase: FingerPhase, event: PointerEvent) => {
    acts.finger(phase, { ...placeOf(event), id: event.pointerId, time: event.timeStamp });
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
          finger("move", event);
          return;
        }
        acts.move(placeOf(event));
      },
      { signal },
    );
    surface.addEventListener(
      "pointerleave",
      () => {
        if (pendingPreviewDrop !== undefined) {
          return;
        }
        acts.leave();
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
          event.preventDefault();
          capturePointer(surface, event.pointerId);
          finger("down", event);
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
          event.preventDefault();
          finger("up", event);
        } else {
          released(event);
        }
      },
      { signal },
    );
    surface.addEventListener(
      "pointercancel",
      (event) => (byFinger(event) ? finger("cancel", event) : undefined),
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
        const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? "pixels" : "lines";
        acts.wheel(placeOf(event), { x: event.deltaX, y: event.deltaY }, unit, event);
        event.preventDefault();
      },
      { passive: false, signal },
    );
  }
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
    { signal },
  );
  stage.addEventListener(
    "dragover",
    (event) => {
      acceptDrop(event);
      moveLiveDrag(event);
    },
    { signal },
  );
  stage.addEventListener(
    "dragleave",
    (event) => {
      if (!stage.contains(event.relatedTarget as Node | null)) {
        endLiveDrag();
      }
    },
    { signal },
  );
  window.addEventListener(
    "dragend",
    () => {
      activeSessionFiles = undefined;
      endLiveDrag();
    },
    { signal },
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
    { capture: true, signal },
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
    { signal },
  );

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
      // Composing, or a key of a phone's keyboard, which tells no key but 229: the text
      // comes of it.
      if (event.isComposing || event.keyCode === 229) {
        keyboard.settle(event);
        return;
      }
      if (acts.keyDown(event)) {
        event.preventDefault();
      }
    },
    { signal },
  );
  keys.addEventListener(
    "keyup",
    (event) => {
      if (pendingPreviewDrop === undefined) {
        acts.keyUp(event);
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
  keys.addEventListener("compositionupdate", (event) => acts.text(event.data, true), { signal });
  keys.addEventListener(
    "compositionend",
    (event) => {
      acts.text(event.data);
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
        acts.text(event.data);
      }
      if (/^insert(?:LineBreak|Paragraph)$/u.test(event.inputType)) {
        acts.press("Enter");
      }
      if (event.inputType === "deleteContentBackward") {
        acts.press("Backspace");
      }
      if (event.inputType === "deleteContentForward") {
        acts.press("Delete");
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
    { signal },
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
