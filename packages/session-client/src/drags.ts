import type { SessionInput } from "./acts.ts";
import { DragPhase } from "./gen/aperture/live/v1/live_pb.ts";
import type { ClipboardForm, Point, Size } from "./model.ts";
import type { Outgoing } from "./socket.ts";

const MOVE_INTERVAL_MS = 25;
const SETTLE_MOVES = 4;
const SETTLE_INTERVAL_MS = 50;
// Sites like Discord clear their drag overlay if no `dragover` arrives for ~1 s.
const KEEPALIVE_INTERVAL_MS = 250;

/** What is dragged over the picture, as far as that is known before it is dropped. */
export type Dragged =
  /** Files of the session's own, by their paths there. */
  | { readonly kind: "session"; readonly paths: readonly string[] }
  /** Files from outside of it, by their media types. */
  | { readonly kind: "os"; readonly types: readonly string[] }
  | { readonly kind: "text" };

export interface DragsWiring {
  readonly send: (message: Outgoing) => void;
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
  readonly failed: (what: string, cause: unknown) => void;
}

/** A drag over the picture, which the page sees live. Places are the watched target's. */
export interface Drags {
  /** What is dragged now. */
  readonly kind: () => Dragged["kind"] | undefined;
  readonly enter: (at: Point, dragged: Dragged) => void;
  /** Told again while the pointer rests, it keeps the page's own drop overlay open. */
  readonly move: (at: Point) => void;
  readonly leave: () => void;
  /** Lets go of the session's own files, which the page was told of as they came. */
  readonly drop: (at: Point) => void;
  /** Lets go of files from outside, which the page gets once they are in the session. */
  readonly dropFiles: (at: Point, files: readonly File[]) => void;
  /** Files that were dropped are on their way, and the page's drag is held until then. */
  readonly isHeld: () => boolean;
  /** Gives up what `isHeld` tells of. */
  readonly cancel: () => void;
}

const TEXT_ENCODER = new TextEncoder();

export const makeDrags = (wiring: DragsWiring): Drags => {
  const { send } = wiring;
  let live:
    | {
        readonly kind: Dragged["kind"];
        moves: number;
        lastSent: number;
        lastX: number;
        lastY: number;
      }
    | undefined;
  let held: { readonly cancel: () => void } | undefined;

  const sendLeave = () => send({ case: "drag", value: { phase: DragPhase.LEAVE, x: 0, y: 0 } });

  /** A pixel to the side and back, which a page takes for a pointer that moves. */
  const nudged = (at: Point, step: number): Point => {
    const width = wiring.watched()?.width ?? 0;
    const nudge = step % 2 === 1 ? (at.x + 1 < width ? 1 : -1) : 0;
    return { x: Math.max(0, at.x + nudge), y: at.y };
  };

  const cancel = () => held?.cancel();

  const leave = () => {
    if (live === undefined) {
      return;
    }
    live = undefined;
    sendLeave();
  };

  const carriedBy = (dragged: Dragged) => {
    switch (dragged.kind) {
      case "session": {
        return { content: { forms: [wiring.sessionFiles(dragged.paths)] } };
      }
      case "os": {
        return { previewFileTypes: [...dragged.types] };
      }
      case "text": {
        return { content: { forms: [{ type: "text/plain", data: TEXT_ENCODER.encode(" ") }] } };
      }
    }
  };

  const enter = (at: Point, dragged: Dragged) => {
    cancel();
    live = { kind: dragged.kind, moves: 0, lastSent: performance.now(), lastX: at.x, lastY: at.y };
    send({ case: "drag", value: { phase: DragPhase.ENTER, ...at, ...carriedBy(dragged) } });
  };

  const move = (at: Point) => {
    if (live === undefined) {
      return;
    }
    const now = performance.now();
    const moved = Math.abs(at.x - live.lastX) >= 0.5 || Math.abs(at.y - live.lastY) >= 0.5;
    if (moved) {
      if (now - live.lastSent < MOVE_INTERVAL_MS) {
        return;
      }
      live.moves += 1;
      live.lastSent = now;
      live.lastX = at.x;
      live.lastY = at.y;
      send({ case: "drag", value: { phase: DragPhase.MOVE, ...at } });
      return;
    }
    // Even when the pointer pauses, pulse a nudged motion rapidly while settling and then
    // periodically as a keepalive so sites with dragover inactivity timers (e.g. Discord's
    // 1 s `dragOverTimeout`) keep their drop overlay open.
    const interval = live.moves < SETTLE_MOVES ? SETTLE_INTERVAL_MS : KEEPALIVE_INTERVAL_MS;
    if (now - live.lastSent >= interval) {
      live.moves += 1;
      live.lastSent = now;
      send({ case: "drag", value: { phase: DragPhase.MOVE, ...nudged(at, live.moves) } });
    }
  };

  const drop = (at: Point) => {
    live = undefined;
    send({ case: "drag", value: { phase: DragPhase.DROP, ...at } });
  };

  /**
   * Holds the live preview drag open while uploading so the page's drop overlay stays
   * up and receives the real files in a single gesture without closing and reopening.
   * Keeps pulsing nudged `MOVE` heartbeats during the upload so dragover inactivity
   * timers (like Discord's 1 s timeout) and the tab lease stay alive until drop.
   */
  const hold = (at: Point, files: readonly File[], moves: number) => {
    cancel();
    const abort = new AbortController();
    let isCancelled = false;
    let heartbeat: ReturnType<typeof setTimeout> | undefined;
    let settle: (() => void) | undefined;
    const stopHeartbeat = () => {
      clearTimeout(heartbeat);
      heartbeat = undefined;
      settle?.();
      settle = undefined;
    };
    const letGo = () => {
      if (held === holding) {
        held = undefined;
      }
    };
    const holding = {
      cancel: () => {
        if (isCancelled) {
          return;
        }
        isCancelled = true;
        stopHeartbeat();
        abort.abort();
        letGo();
        sendLeave();
      },
    };
    held = holding;
    const remaining = Math.max(0, SETTLE_MOVES - moves);
    let step = 0;
    const settled =
      remaining === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            settle = resolve;
          });
    const startedTab = wiring.watchedTab();
    const beat = (delay: number) => {
      heartbeat = setTimeout(() => {
        if (isCancelled) {
          return;
        }
        if (wiring.watchedTab() !== startedTab) {
          holding.cancel();
          return;
        }
        step += 1;
        send({ case: "drag", value: { phase: DragPhase.MOVE, ...nudged(at, step) } });
        if (step === remaining && settle !== undefined) {
          const finish = settle;
          settle = undefined;
          setTimeout(finish, SETTLE_INTERVAL_MS);
        }
        beat(step < remaining ? SETTLE_INTERVAL_MS : KEEPALIVE_INTERVAL_MS);
      }, delay);
    };
    beat(remaining > 0 ? SETTLE_INTERVAL_MS : KEEPALIVE_INTERVAL_MS);
    Promise.all([
      wiring.listed(files, {
        signal: abort.signal,
        cancel: holding.cancel,
        escToCancel: true,
      }),
      settled,
    ]).then(
      ([uploadedForm]) => {
        if (isCancelled) {
          return;
        }
        stopHeartbeat();
        letGo();
        if (wiring.watchedTab() !== startedTab) {
          sendLeave();
          return;
        }
        send({
          case: "drag",
          value: { phase: DragPhase.DROP, ...at, content: { forms: [uploadedForm] } },
        });
      },
      (cause: unknown) => {
        if (isCancelled) {
          return;
        }
        holding.cancel();
        wiring.failed("a drop", cause);
      },
    );
  };

  const dropFiles = (at: Point, files: readonly File[]) => {
    const moves = live?.moves ?? 0;
    live = undefined;
    if (wiring.dragTargetAccepted() !== false) {
      hold(at, files, moves);
      return;
    }
    // The page does not accept drops: release the preview grab immediately and upload
    // straight to Uploads in the background without blocking page interaction.
    sendLeave();
    const abort = new AbortController();
    wiring
      .listed(files, { signal: abort.signal, cancel: () => abort.abort(), escToCancel: false })
      .catch((cause: unknown) => {
        if (!abort.signal.aborted) {
          wiring.failed("an upload", cause);
        }
      });
  };

  return {
    kind: () => live?.kind,
    enter,
    move,
    leave,
    drop,
    dropFiles,
    isHeld: () => held !== undefined,
    cancel,
  };
};

/** Input that comes to nothing while a drop waits for its files, but for the Escape that ends it. */
export const inputBeside = (
  input: SessionInput,
  { isHeld, cancel }: Pick<Drags, "isHeld" | "cancel">,
): SessionInput => {
  const free =
    <Args extends readonly unknown[]>(act: (...args: Args) => void) =>
    (...args: Args) => {
      if (!isHeld()) {
        act(...args);
      }
    };
  return {
    move: free(input.move),
    leave: free(input.leave),
    button: free(input.button),
    wheel: free(input.wheel),
    finger: free(input.finger),
    keyDown: (key) => !isHeld() && input.keyDown(key),
    keyUp: free(input.keyUp),
    press: (code, modifiers) => {
      if (isHeld()) {
        if (code === "Escape") {
          cancel();
        }
        return;
      }
      input.press(code, modifiers);
    },
    text: free(input.text),
    releaseKeys: input.releaseKeys,
  };
};

/** Files dragged over the picture from outside of the program that shows it. */
export interface FileDrag {
  /** They are over it, and of these media types. Told once, it holds until the next time. */
  readonly over: (at: Point, types: readonly string[]) => void;
  readonly leave: () => void;
  readonly drop: (at: Point, files: readonly File[]) => void;
}

/** `within` has the place in the watched target for one on the screen. */
export const makeFileDrag = (drags: Drags, within: (at: Point) => Point | undefined): FileDrag => {
  let pulse: ReturnType<typeof setInterval> | undefined;
  const leave = () => {
    clearInterval(pulse);
    drags.leave();
  };
  return {
    over: (at, types) => {
      const place = within(at);
      if (place === undefined) {
        return;
      }
      if (drags.kind() === undefined) {
        drags.enter(place, { kind: "os", types });
      } else {
        drags.move(place);
      }
      clearInterval(pulse);
      pulse = setInterval(() => drags.move(place), SETTLE_INTERVAL_MS);
    },
    leave,
    drop: (at, files) => {
      const place = within(at);
      if (place === undefined || files.length === 0) {
        leave();
        return;
      }
      clearInterval(pulse);
      drags.dropFiles(place, files);
    },
  };
};
