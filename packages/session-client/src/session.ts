import * as UrlPath from "@aperture-browser/shared/url-path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { makeActs, type SessionInput } from "./acts.ts";
import {
  type Address,
  devtoolsUrl,
  faviconUrl,
  fileUrl,
  previewUrl,
  screenshotUrl,
  socketUrl,
} from "./address.ts";
import * as Clipboard from "./clipboard.ts";
import { CODECS, decodable, waysHere } from "./codecs.ts";
import { type FileDrag, inputBeside, makeDrags, makeFileDrag } from "./drags.ts";
import type { SessionError } from "./errors.ts";
import { DragPhase, type Tile, type VideoFrame } from "./gen/aperture/live/v1/live_pb.ts";
import * as Http from "./http.ts";
import * as Input from "./input.ts";
import { KEY, makeKeyboard } from "./keys.ts";
import {
  ALONGS,
  type Along,
  type ClipboardEvent,
  type ClipboardForm,
  downloadOf,
  type DropUpload,
  type Failure,
  failureOf,
  fileRequestOf,
  formatOf,
  FORMATS,
  LEASE_ACTIONS,
  type LeaseAction,
  PAGE_MODES,
  type PageMode,
  menuOf,
  type Picture,
  type PictureSettings,
  type Point,
  type PointerMark,
  pointerOf,
  STROKE_PHASE,
  type StrokePhase,
  type StrokePoint,
  strokeOf,
  type Target,
  type PictureWay,
  PIXELS,
  featuresOf,
  type Pace,
  paceOf,
  restoringOf,
  NO_FEATURES,
  presenceOf,
  QUALITIES,
  type Snapshot,
  statusOf,
  targetOf,
  type VideoFormat,
} from "./model.ts";
import type { Platform, View } from "./platform.ts";
import * as Socket from "./socket.ts";
import * as Sound from "./sound.ts";
import { makeSurface } from "./surface.ts";

export interface ConnectOptions extends Address {
  /** The way the picture is to come at first; the best this browser can do when left out. */
  readonly pixels?: PictureWay | undefined;
  /**
   * The tab to watch first; the one watched last in the session when left out, or when the
   * session has no such tab.
   */
  readonly tab?: number | undefined;
  /**
   * What stands in for a browser where there is none, as in a native app. The picture is
   * then shown by whoever connects, by `onVideo` and `setView`, and input is told with
   * `input`; nothing is attached.
   */
  readonly platform?: Platform | undefined;
}

/** Where the watched target's page is taken. */
export type Destination = { readonly url: string } | { readonly along: Along };

export interface GoOptions {
  /** The page opens in a new tab rather than in the target's. */
  readonly newTab?: boolean | undefined;
  /** Opens the new tab right after this tab instead of at the end. */
  readonly after?: number | undefined;
}

/**
 * A change of how the picture comes. A key that is left out keeps what it has; one that
 * is there and undefined leaves the choice to the session again.
 */
export interface PictureChange extends PictureSettings {
  readonly way?: PictureWay;
}

/** The snapshot as a store, as `useSyncExternalStore` takes one. */
export interface SnapshotStore {
  /** Referentially stable until something changes. */
  readonly get: () => Snapshot;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface FitOptions {
  /**
   * Fit only once the tab is this member's to size: it holds the tab, or nobody holds it
   * and nobody else watches it. Without it the fitting is the member's own doing and takes
   * the tab as any input does.
   */
  readonly whenFree?: boolean;
  /**
   * The page is also drawn with as many of the screen's pixels to one of its own as there
   * are here, up to 2, and no coarser than it is on any screen. A tab has one scale for
   * everyone; without this it keeps the one it has.
   */
  readonly sharp?: boolean;
}

export interface SessionService {
  readonly store: SnapshotStore;
  readonly snapshot: Effect.Effect<Snapshot>;
  /** The snapshot as it is, then every snapshot after it. */
  readonly changes: Stream.Stream<Snapshot>;
  /** What is copied in the session, after this browser's clipboard was offered it. */
  readonly clipboard: Stream.Stream<ClipboardEvent>;
  readonly onClipboard: (listener: (event: ClipboardEvent) => void) => () => void;
  /** Progress and outcome of files uploaded by dropping or pasting onto the page. */
  readonly dropUploads: Stream.Stream<DropUpload>;
  readonly onDropUpload: (listener: (event: DropUpload) => void) => () => void;
  /** What this client asked for and the session did not do. */
  readonly failures: Stream.Stream<Failure>;
  readonly onFailure: (listener: (failure: Failure) => void) => () => void;
  /**
   * A finger moved the watched tab's page, by this much of the target's pixels each time:
   * down the page where `y` is more than nothing. It tells what the finger did, whether
   * or not the page had anywhere to go.
   */
  readonly dragged: Stream.Stream<{ readonly x: number; readonly y: number }>;
  readonly onDragged: (
    listener: (by: { readonly x: number; readonly y: number }) => void,
  ) => () => void;
  /** Where the other members' pointers are on the watched tab, as they move. */
  readonly onPointer: (listener: (pointer: PointerMark) => void) => () => void;
  /** The strokes the other members draw over the watched tab, point by point. */
  readonly onStroke: (listener: (point: StrokePoint) => void) => () => void;
  /**
   * Follows a member to whichever tab it watches, until this client selects a tab itself;
   * nobody when left out.
   */
  readonly follow: (member?: number) => Effect.Effect<void>;
  /**
   * Stops looking at the session and stays connected: no picture and no sound come, and
   * this member is out of the session, until `wake`. The targets are still told of.
   */
  readonly rest: Effect.Effect<void>;
  /** Looks again, at `tab`, or at the tab watched before the rest. */
  readonly wake: (tab?: number) => Effect.Effect<void>;
  /**
   * Shows the others a point of a stroke over the watched tab, in the tab's logical
   * pixels. The client numbers its strokes.
   */
  readonly draw: (
    stroke: number,
    phase: StrokePhase,
    at: { readonly x: number; readonly y: number },
  ) => Effect.Effect<void>;
  /**
   * Shows the others where this client's pointer is over the watched tab while it gives
   * the tab no input, as while it draws; nowhere when left out.
   */
  readonly point: (at?: { readonly x: number; readonly y: number }) => Effect.Effect<void>;

  readonly select: (tab: number) => Effect.Effect<void>;
  readonly go: (to: Destination, options?: GoOptions) => Effect.Effect<void>;
  readonly newTab: Effect.Effect<void>;
  readonly closeTab: (tab: number) => Effect.Effect<void>;
  /** Moves `tab` before `before`, or to the end of the strip when left out. */
  readonly moveTab: (tab: number, before?: number) => Effect.Effect<void>;
  /**
   * Gives `tab` `after` seconds to sit unused before it closes by itself, from now, or
   * none: it stays open until it is closed.
   */
  readonly setAutoClose: (tab: number, after: number | undefined) => Effect.Effect<void>;
  /**
   * `fit` has the watched target's viewport follow the attached stage's size. With
   * `whenFree` the fitting waits its turn, see [`FitOptions`].
   */
  readonly setViewport: (
    viewport: Http.ViewportSize | "fit",
    options?: FitOptions,
  ) => Effect.Effect<void>;
  /** Gives the watched target another scale and leaves its size, fitted or not, as it is. */
  readonly setScale: (scale: number) => Effect.Effect<void>;
  /** Sets how the watched tab's pages are shown, for a member that holds the tab. */
  readonly setMode: (mode: PageMode) => Effect.Effect<void>;
  readonly setPicture: (change: PictureChange) => Effect.Effect<void>;
  /**
   * Mutes a tab for this client, or lets it be heard again. A tab is heard while it is
   * watched, once the browser lets a page play sound: after the first click or key.
   */
  readonly setMuted: (tab: number, muted: boolean) => Effect.Effect<void>;
  /**
   * Whether this client is only kept connected, with nobody looking at it. What the
   * session copies meanwhile is not offered to this browser's clipboard, and to the other
   * members this one watches and holds no tab, so its page is theirs to size. The picture
   * goes on, which `rest` stops.
   */
  readonly setBackground: (background: boolean) => Effect.Effect<void>;
  readonly lease: (action: LeaseAction) => Effect.Effect<void>;
  /**
   * Shows the picture in the surfaces and takes their input, until the scope closes. One
   * set of surfaces at a time.
   */
  readonly attach: (surfaces: Input.Surfaces) => Effect.Effect<void, never, Scope.Scope>;
  /**
   * The watched target's video without its sound, now and whenever it is another one; none
   * while no connection brings it. For a program that shows it itself.
   */
  readonly onVideo: (listener: (stream: MediaStream | undefined) => void) => () => void;
  /**
   * Where the picture is shown, for a program that shows it itself; nowhere when left out.
   * A viewport that fits follows it, and input is told by it.
   */
  readonly setView: (view?: View) => Effect.Effect<void>;
  /** What a person does to the watched tab, in the places of the view that was set. */
  readonly input: SessionInput;
  /** Files dragged over the picture from outside of the program, in the same places. */
  readonly fileDrag: FileDrag;
  /** Gives the keyboard to the session, as a click on the picture does. */
  readonly focus: Effect.Effect<void>;
  readonly dismissMenu: Effect.Effect<void>;
  /** Asks for a picture the watched page shows; it comes as what the session copied. */
  readonly copyPicture: (url: string) => Effect.Effect<void>;
  /** Puts content on the session's clipboard, for a paste there to take. */
  readonly writeClipboard: (forms: readonly ClipboardForm[]) => Effect.Effect<void>;
  /**
   * Pastes into the session: the forms given, or what this browser's clipboard has where
   * a page may read it. False when there was nothing to paste.
   */
  readonly paste: (forms?: readonly ClipboardForm[]) => Effect.Effect<boolean>;
  /** Copies what is selected in the session; it comes as what the session copied. */
  readonly copySelection: Effect.Effect<void>;
  readonly selectAll: Effect.Effect<void>;
  /**
   * Puts content on this browser's clipboard from a click, for what the session copied
   * and the clipboard did not take by itself: text is copied, a picture opens to be
   * copied by hand.
   */
  readonly copyHere: (forms: readonly ClipboardForm[]) => Effect.Effect<boolean>;

  readonly upload: (
    file: File,
    onProgress?: (progress: Http.UploadProgress) => void,
  ) => Effect.Effect<Http.Uploaded, SessionError>;
  readonly uploads: Effect.Effect<Http.Uploaded[], SessionError>;
  readonly removeUpload: (name: string) => Effect.Effect<void, SessionError>;
  readonly removeDownload: (name: string) => Effect.Effect<void, SessionError>;
  /** Answers a page's request for files with uploads, by name; with none it is dismissed. */
  readonly chooseFiles: (request: number, names: readonly string[]) => Effect.Effect<void>;
  /** The browser's DevTools frontend for a target. */
  readonly devtoolsUrl: (target: string) => string;
  /** An authenticated URL of one of the session's files, such as `downloads/<name>`. */
  readonly fileUrl: (path: string) => string;
  /** The target as it looks now; `width` asks for a smaller picture, that many pixels wide. */
  readonly screenshotUrl: (tab: number, width?: number) => string;
  /** The target as it looked a moment ago, small: for a list of the tabs. */
  readonly previewUrl: (tab: number) => string;
  /**
   * The icon of the target's page, which the session fetches as its browser does anything
   * else of the page: the page's site is told nothing of who watches. None for a page
   * that is not of the web.
   */
  readonly faviconUrl: (target: Target) => string | undefined;
  readonly recordings: {
    readonly list: Effect.Effect<Http.Recording[], SessionError>;
    readonly get: (id: string) => Effect.Effect<Http.Recording, SessionError>;
    readonly start: (options?: Http.StartRecording) => Effect.Effect<Http.Recording, SessionError>;
    /** Stops a recording; its edit is made with `options`. */
    readonly stop: (
      id: string,
      options?: Http.EditRecording,
    ) => Effect.Effect<Http.Recording, SessionError>;
    /** Makes the edit of a stopped recording again, with other options. */
    readonly edit: (
      id: string,
      options?: Http.EditRecording,
    ) => Effect.Effect<Http.Recording, SessionError>;
    /** Has a running recording go on with another tab. */
    readonly retarget: (id: string, tab: number) => Effect.Effect<Http.Recording, SessionError>;
    /** Adds an annotation to the recording named, or to the only one that runs. */
    readonly annotate: (
      annotation: Http.RecordingAnnotation,
      id?: string,
    ) => Effect.Effect<void, SessionError>;
  };
  /** The cookies and local storage of the session's browser, for whoever runs the session. */
  readonly storageState: {
    readonly export: (
      asked?: Http.StorageStateAsked,
    ) => Effect.Effect<Http.StorageState, SessionError>;
    readonly import: (state: Http.StorageState) => Effect.Effect<void, SessionError>;
  };
  /**
   * How the session's automation moves the pointer in what is recorded. The snapshot's
   * `pace` tells it as it is set, by anyone.
   */
  readonly pace: {
    readonly get: Effect.Effect<Pace, SessionError>;
    readonly set: (pace: Pace) => Effect.Effect<Pace, SessionError>;
  };
  readonly screenshots: {
    readonly list: Effect.Effect<Http.Screenshot[], SessionError>;
    /** Takes one of a target, the newest when none is named, and keeps it in the files. */
    readonly take: (tab?: number) => Effect.Effect<Http.Screenshot, SessionError>;
  };
}

/** A WebRTC connection that says nothing for this long is taken not to connect. */
const RTC_CONNECTS_WITHIN = "8 seconds";

/**
 * What frames are asked for when the choice is left to this client: sharp color where
 * frames are decoded here. Over WebRTC the session picks what every browser takes.
 */
const BEST_FRAMES: readonly VideoFormat[] = ["full-chroma", "h264"];
/**
 * What is asked for on another platform than a browser. The session sends the first that
 * the connection takes, and a library without a decoder for H.264 leaves that out.
 */
const PLATFORM_FORMATS: readonly VideoFormat[] = ["h264", "vp9"];

/** How long sound that was sent before a tab was to be heard keeps arriving. */
const SOUND_SETTLES_MS = 300;

const pixels = (side: number) => Math.max(0, Math.round(side));

/** The widest the shorter side of a phone's window is, in CSS pixels. */
const PHONE_WITHIN = 600;
/**
 * The most pixels a page draws to one of its own, unless it is given another scale: a phone's
 * screen has three and more, and a picture of that many is three
 * times the video of one of two, which reads as well on a screen that small.
 */
const SHARPEST = 2;

/** The scale of a page that is drawn for a screen with so many pixels to each of its own. */
const sharpest = (screen: number) => Math.min(Math.max(screen, 1), SHARPEST);

/**
 * Whether this is a phone: a finger is what points, and the window is narrow. A tablet
 * and a laptop with a touch screen are none.
 */
const onPhone = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(pointer: coarse)").matches &&
  Math.min(window.innerWidth, window.innerHeight) <= PHONE_WITHIN;

/**
 * Connects to a session. Closing the scope unwires what is attached, ends the picture's
 * WebRTC connection and decoder, then the sound, then the session socket.
 */
export const make = Effect.fn("Session.make")(function* (options: ConnectOptions) {
  const address: Address = { url: options.url, token: options.token, name: options.name };
  const { platform } = options;
  const ways: readonly PictureWay[] = platform === undefined ? waysHere() : ["video"];
  const Rtc = platform ?? globalThis;

  let way = ways[Math.max(0, ways.indexOf(options.pixels ?? "video"))] ?? "tiles";
  let settings: PictureSettings = {};
  let closed = false;
  let sounds = false;
  let fitting = false;
  let fitsSharp = false;
  let attached: Input.Surfaces | undefined;
  let view: View | undefined;
  let menuAt = { x: 0, y: 0 };

  let snapshot: Snapshot = {
    connection: { state: "connecting" },
    targets: [],
    selected: undefined,
    presence: undefined,
    downloads: [],
    fileRequests: [],
    cursor: "default",
    drawn: null,
    picture: {
      way,
      ways,
      status: undefined,
      formats: [],
      settings,
      rtc: undefined,
      failure: undefined,
    },
    features: NO_FEATURES,
    pace: "fast",
    restoring: undefined,
    muted: [],
    menu: undefined,
    typing: false,
    dragTargetAccepted: undefined,
    fit: false,
    phone: platform?.phone ?? onPhone(),
  };
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  // What the session tells again as it was leaves the snapshot the one it is.
  const update = (change: Partial<Snapshot>) => {
    const changed = Object.entries(change).filter(
      ([key, value]) => !Equal.equals(snapshot[key as keyof Snapshot], value),
    );
    if (changed.length === 0) {
      return;
    }
    snapshot = { ...snapshot, ...Object.fromEntries(changed) };
    for (const listener of listeners) {
      listener();
    }
  };
  const makeTopic = <A>() => {
    const set = new Set<(value: A) => void>();
    const listen = (listener: (value: A) => void) => {
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    };
    const emit = (value: A) => {
      for (const listener of set) {
        listener(value);
      }
    };
    const stream = Stream.callback<A>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => listen((value) => Queue.offerUnsafe(queue, value))),
        (unsubscribe) => Effect.sync(unsubscribe),
      ),
    );
    return { listen, emit, stream };
  };
  const clipboard = makeTopic<ClipboardEvent>();
  const dropUploads = makeTopic<DropUpload>();
  const dragged = makeTopic<{ readonly x: number; readonly y: number }>();
  const failures = makeTopic<Failure>();
  const pointer = makeTopic<PointerMark>();
  const stroke = makeTopic<StrokePoint>();
  const video = makeTopic<MediaStream | undefined>();
  const syncDrawn = () => {
    const size =
      attached === undefined
        ? null
        : way === "video"
          ? { width: attached.video.videoWidth, height: attached.video.videoHeight }
          : surface.size();
    const next = size !== null && size.width > 0 && size.height > 0 ? size : null;
    if (snapshot.drawn?.width === next?.width && snapshot.drawn?.height === next?.height) {
      return;
    }
    update({ drawn: next });
  };
  const updatePicture = (change: Partial<Picture>) => {
    update({ picture: { ...snapshot.picture, ...change } });
    if (change.way !== undefined) {
      syncDrawn();
    }
  };
  const watched = () => snapshot.targets.find((target) => target.tab === snapshot.selected);
  let background = false;

  const socket = yield* Socket.open(socketUrl(address), {
    opened: () => {
      update({ connection: { state: "open" } });
      socket.send({ case: "device", value: { phone: snapshot.phone } });
      if (background) {
        socket.send({ case: "background", value: { on: true } });
      }
      runFork(start());
    },
    message: (message) => receive(message),
    closed: (reason) => {
      pendingSelect = undefined;
      update({
        connection: reason === undefined ? { state: "closed" } : { state: "closed", reason },
      });
      // The session lets go of the keys this client held as the socket goes.
      keyboard.releaseAll();
      // A picture that comes on a connection of its own would go on without the session.
      runFork(stop());
    },
  });
  const sound = yield* Sound.make();
  const surface = makeSurface();
  const scope = yield* Effect.scope;
  // Whatever brings the picture now lives below this, and ends before the sound does.
  const pictureScope = yield* Scope.fork(scope);
  const runFork = yield* FiberSet.makeRuntime<never, void, never>();
  const runPromise = yield* FiberSet.makeRuntimePromise<never>();

  interface Peer {
    readonly connection: RTCPeerConnection;
    /** Carries pointer motion apart from everything else. */
    readonly pointer: RTCDataChannel;
  }
  let peer: Peer | undefined;
  let stream: MediaStream | undefined;
  let decoder: VideoDecoder | undefined;
  let decodes: VideoFormat | undefined;
  let wayScope: Scope.Closeable | undefined;
  /** The tab a hello says it watches first. */
  let firstTab = options.tab;
  /** Nobody looks for now: see `rest`. */
  let resting = false;
  // Counts the times the picture was started, for what was awaited to tell it is stale.
  let turns = 0;

  const nonDroppablePage = () => {
    const url = watched()?.url ?? "";
    return url === "" || url.startsWith("chrome://") || url.startsWith("about:");
  };

  const send = (message: Socket.Outgoing) => {
    if (message.case === "drag" && message.value.phase !== DragPhase.MOVE) {
      update({
        dragTargetAccepted:
          message.value.phase === DragPhase.ENTER && nonDroppablePage() ? false : undefined,
      });
    }
    const pointer = peer?.pointer;
    if (message.case === "pointerMotion" && pointer?.readyState === "open") {
      pointer.send(new Uint8Array(Socket.encode(message)));
      return;
    }
    socket.send(message);
  };

  const keyboard = makeKeyboard((code, pressed) =>
    socket.send({ case: "key", value: { code, pressed } }),
  );

  /** Says how the picture is to come: again whenever something changes that. */
  const hello = Effect.fn("Session.hello")(function* () {
    // A hello ends the rest, which `wake` alone is to do.
    if (resting) {
      return;
    }
    const asked = way;
    const decoded = yield* Effect.tryPromise(() => decodable(asked)).pipe(
      Effect.orElseSucceed((): VideoFormat[] => []),
    );
    if (closed || resting || asked !== way) {
      return;
    }
    if (settings.format !== undefined && !decoded.includes(settings.format)) {
      const { format: _, ...kept } = settings;
      settings = kept;
    }
    updatePicture({ formats: decoded, settings });
    const best =
      platform !== undefined
        ? PLATFORM_FORMATS
        : asked === "frames"
          ? BEST_FRAMES.filter((format) => decoded.includes(format))
          : [];
    const wanted = settings.format === undefined ? best : [settings.format];
    send({
      case: "hello",
      value: {
        pixels: PIXELS[asked],
        formats: wanted.map((format) => FORMATS[format]),
        quality: settings.quality === undefined ? undefined : QUALITIES[settings.quality],
        fps: settings.fps,
        // With a WebRTC connection the sound comes on a track of that.
        audio: sounds && asked !== "video",
        // Taken while the client watches nothing yet, as it does once.
        tab: firstTab,
      },
    });
  });

  const closeDecoder = () => {
    if (decoder !== undefined && decoder.state !== "closed") {
      decoder.close();
    }
    decoder = undefined;
    decodes = undefined;
  };

  /** What fails falls to the next way: video over WebRTC, the same video as frames, tiles. */
  const fall = (reason: string) => {
    const failed = way;
    const next = ways[ways.indexOf(failed) + 1];
    if (closed || !socket.isOpen()) {
      return;
    }
    if (next === undefined) {
      runFork(stop().pipe(Effect.andThen(Effect.sync(() => updatePicture({ failure: reason })))));
      return;
    }
    way = next;
    runFork(Effect.logWarning(`${failed}: ${reason}`).pipe(Effect.andThen(start())));
  };

  /** Shows the stream that brings the picture from now on. */
  const bring = (brought: MediaStream | undefined) => {
    stream = brought;
    if (attached !== undefined) {
      attached.video.srcObject = brought ?? null;
    }
    video.emit(brought);
  };

  const watchVideo = Effect.fn("Session.watchVideo")(function* (
    turn: number,
    within: Scope.Closeable,
  ) {
    const connection = yield* Effect.acquireRelease(
      Effect.sync(() => new Rtc.RTCPeerConnection()),
      (made) =>
        Effect.sync(() => {
          made.close();
          if (peer?.connection === made) {
            peer = undefined;
          }
          bring(undefined);
          sound.track(undefined);
        }),
    ).pipe(Scope.provide(within));
    connection.addTransceiver("video", { direction: "recvonly" });
    connection.addTransceiver("audio", { direction: "recvonly" });
    // A move that is lost is not worth waiting for: the next one says where the pointer is.
    const pointer = connection.createDataChannel("pointer", { ordered: true, maxRetransmits: 0 });
    peer = { connection, pointer };
    let connected = false;

    connection.addEventListener("track", (event) => {
      if (event.track.kind === "audio") {
        sound.track(event.track);
        return;
      }
      // Frames are shown as they come: one that waits to be smoothed is one seen late.
      const receiver: RTCRtpReceiver & { playoutDelayHint?: number } = event.receiver;
      receiver.jitterBufferTarget = 0;
      receiver.playoutDelayHint = 0;
      bring(new Rtc.MediaStream([event.track]));
    });
    connection.addEventListener("connectionstatechange", () => {
      if (peer?.connection !== connection) {
        return;
      }
      updatePicture({ rtc: connection.connectionState });
      if (connection.connectionState === "connected") {
        connected = true;
      }
      if (connection.connectionState === "failed") {
        // One that worked was lost with the network it was on. Where nothing else brings
        // the picture, another is made by the network there is now.
        if (connected && ways.at(-1) === "video") {
          runFork(start());
        } else {
          fall("WebRTC failed");
        }
      }
    });

    const offer = yield* Effect.tryPromise(async () => {
      await connection.setLocalDescription(await connection.createOffer());
      return connection.localDescription?.sdp;
    }).pipe(Effect.result);
    if (closed || turn !== turns) {
      return;
    }
    if (Result.isFailure(offer) || offer.success === undefined) {
      const cause = Result.isFailure(offer) ? offer.failure.cause : undefined;
      fall(cause instanceof Error ? cause.message : "WebRTC made no offer");
      return;
    }
    send({ case: "rtcOffer", value: { sdp: offer.success } });

    // A network that drops its packets says nothing.
    const waiting = runFork(
      Effect.sleep(RTC_CONNECTS_WITHIN).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (turn === turns && connection.connectionState !== "connected") {
              fall("WebRTC did not connect");
            }
          }),
        ),
      ),
    );
    yield* Scope.addFinalizer(
      within,
      Effect.sync(() => waiting.interruptUnsafe()),
    );
  });

  /** Ends however the picture comes. */
  const stop = Effect.fn("Session.stop")(function* () {
    turns += 1;
    const before = wayScope;
    wayScope = undefined;
    if (before !== undefined) {
      yield* Scope.close(before, Exit.void);
    }
  });

  /** Starts the picture the way it is to come, in place of however it came before. */
  const start: () => Effect.Effect<void> = Effect.fn("Session.start")(function* () {
    yield* stop();
    const turn = turns;
    if (closed || resting) {
      return;
    }
    const within = yield* Scope.fork(pictureScope);
    wayScope = within;
    updatePicture({ way, status: undefined, rtc: undefined, failure: undefined });
    yield* Scope.addFinalizer(within, Effect.sync(closeDecoder));
    yield* hello();
    if (closed || turn !== turns || way !== "video") {
      return;
    }
    yield* watchVideo(turn, within);
  });

  const answer = (sdp: string) => {
    const connection = peer?.connection;
    if (connection === undefined) {
      return;
    }
    connection.setRemoteDescription({ type: "answer", sdp }).catch((cause: unknown) => {
      if (peer?.connection === connection) {
        fall(cause instanceof Error ? cause.message : "WebRTC took no answer");
      }
    });
  };

  const shown = (timeUs: bigint) => send({ case: "videoShown", value: { timeUs } });

  const decodeFrame = (frame: VideoFrame) => {
    const format = formatOf(frame.format);
    const takes = frame.tab === snapshot.selected && way === "frames";
    // A frame let go is told too: the session counts on hearing of every frame.
    if (!takes || format === undefined || typeof VideoDecoder === "undefined") {
      shown(frame.timeUs);
      return;
    }
    if (decoder?.state !== "configured" || decodes !== format) {
      if (!frame.keyframe) {
        shown(frame.timeUs);
        return;
      }
      closeDecoder();
      const made = new VideoDecoder({
        output: (picture) => {
          surface.draw(picture, 0, 0, picture.displayWidth, picture.displayHeight);
          syncDrawn();
          shown(BigInt(picture.timestamp));
          picture.close();
        },
        error: (error) => {
          if (decoder === made) {
            fall(error.message);
          }
        },
      });
      made.configure({ codec: CODECS[format], optimizeForLatency: true });
      decoder = made;
      decodes = format;
    }
    try {
      decoder.decode(
        new EncodedVideoChunk({
          type: frame.keyframe ? "key" : "delta",
          timestamp: Number(frame.timeUs),
          data: frame.data,
        }),
      );
    } catch (cause) {
      shown(frame.timeUs);
      fall(cause instanceof Error ? cause.message : "a frame was not decoded");
    }
  };

  // Tiles are drawn in the order they came: each is a part of the picture before it.
  const tiles = yield* Queue.unbounded<Tile>();
  const drawTile = Effect.fnUntraced(function* (tile: Tile) {
    const image = yield* Effect.tryPromise(() =>
      createImageBitmap(new Blob([new Uint8Array(tile.png)], { type: "image/png" })),
    ).pipe(
      Effect.catch((cause) =>
        // The part of the picture stays as it was until a tile covers it again.
        Effect.sync(() => console.warn("A tile of the session's picture was not decoded", cause)),
      ),
    );
    if (image === undefined) {
      return;
    }
    if (tile.tab === snapshot.selected && way === "tiles") {
      surface.draw(image, tile.x, tile.y, tile.width, tile.height);
      syncDrawn();
    }
    image.close();
  });
  runFork(Effect.forever(Queue.take(tiles).pipe(Effect.flatMap(drawTile))));

  /** Puts content on the clipboard here, and tells whether it took it. */
  const writeHere = (forms: readonly ClipboardForm[]) =>
    Effect.tryPromise(() =>
      platform === undefined
        ? Clipboard.write(forms)
        : (platform.clipboard?.write(forms) ?? Promise.resolve(false)),
    ).pipe(Effect.orElseSucceed(() => false));

  /** What the session copied goes to the clipboard here, where the browser lets it. */
  const copied = (forms: readonly ClipboardForm[]) => {
    if (forms.length === 0 || background) {
      return;
    }
    runFork(
      writeHere(forms).pipe(
        Effect.andThen((written) => Effect.sync(() => clipboard.emit({ forms, written }))),
      ),
    );
  };

  const receive = (message: Socket.Incoming) => {
    take(message);
    follow();
    tune();
  };

  let unmuting: ReturnType<typeof setTimeout> | undefined;

  /** Hears the watched tab unless it is muted here, and stops hearing as that changes. */
  const tune = () => {
    const target = watched();
    const on =
      snapshot.features.sound.read && target !== undefined && !snapshot.muted.includes(target.tab);
    if (on === sounds) {
      return;
    }
    sounds = on;
    clearTimeout(unmuting);
    if (on) {
      // What is on its way is still the sound of the tab watched before, or of this one
      // from before it was to be heard: it is let pass, unheard.
      unmuting = setTimeout(() => sound.turn(sounds), SOUND_SETTLES_MS);
    } else {
      sound.turn(false);
    }
    if (way !== "video" && socket.isOpen()) {
      runFork(hello());
    }
  };

  const take = (message: Socket.Incoming) => {
    switch (message.case) {
      case "rtcAnswer": {
        answer(message.value.sdp);
        break;
      }
      case "rtcRefused": {
        // One that comes once the picture comes another way refuses what was given up.
        if (way === "video") {
          fall(message.value.reason);
        }
        break;
      }
      case "videoStatus": {
        updatePicture({ status: statusOf(message.value) });
        break;
      }
      case "failed": {
        failures.emit(failureOf(message.value));
        break;
      }
      case "pointer": {
        pointer.emit(pointerOf(message.value));
        break;
      }
      case "stroke": {
        const point = strokeOf(message.value);
        if (point !== undefined) {
          stroke.emit(point);
        }
        break;
      }
      case "features": {
        update({ features: featuresOf(message.value) });
        break;
      }
      case "paced": {
        update({ pace: paceOf(message.value.pace) });
        break;
      }
      case "restoring": {
        update({ restoring: restoringOf(message.value) });
        break;
      }
      case "presence": {
        update({ presence: presenceOf(message.value) });
        break;
      }
      case "menu": {
        update({ menu: { ...menuOf(message.value), ...menuAt } });
        break;
      }
      case "typing": {
        update({ typing: message.value.editable });
        break;
      }
      case "dragTarget": {
        update({ dragTargetAccepted: message.value.accepted });
        break;
      }
      case "clipboard": {
        copied(message.value.forms.map(({ type, data }) => ({ type, data })));
        break;
      }
      case "downloads": {
        update({ downloads: message.value.downloads.map(downloadOf) });
        break;
      }
      case "fileRequests": {
        update({ fileRequests: message.value.requests.map(fileRequestOf) });
        break;
      }
      case "tile": {
        if (typeof createImageBitmap !== "undefined") {
          Queue.offerUnsafe(tiles, message.value);
        }
        break;
      }
      case "audio": {
        if (way !== "video") {
          sound.hear(message.value.timeUs, message.value.data);
        }
        break;
      }
      case "videoFrame": {
        decodeFrame(message.value);
        break;
      }
      case "targets": {
        update({ targets: message.value.targets.map(targetOf) });
        break;
      }
      case "selected": {
        pendingSelect = undefined;
        update({ selected: message.value.tab, typing: false, dragTargetAccepted: undefined });
        break;
      }
      case "cursor": {
        const { cursor } = message.value;
        const named = cursor.case === "named" && cursor.value !== "" ? cursor.value : "default";
        update({ cursor: cursor.case === "hidden" ? "none" : named });
        break;
      }
    }
  };

  const holdsTab = (target: Target) => {
    const presence = snapshot.presence;
    if (presence === undefined) {
      return false;
    }
    const held = presence.held.find((one) => one.tab === target.tab);
    return held !== undefined && held.holder === presence.you;
  };

  /** Whether somebody may be looking: only then is a tab sized for this window. */
  const isLookedAt = () =>
    !background &&
    !resting &&
    (typeof document === "undefined" || document.visibilityState !== "hidden");

  /**
   * Whether `target` is this member's to size without being asked to: it holds the tab, or
   * nobody holds it and nobody else watches it. A tab has one size for everyone, so a
   * window that merely opens or changes its size does not take the tab from those at work
   * in it.
   */
  const freeTarget = (target: Target | undefined) => {
    if (target === undefined) {
      return false;
    }
    const presence = snapshot.presence;
    if (presence === undefined) {
      return true;
    }
    const held = presence.held.find((one) => one.tab === target.tab);
    if (held !== undefined) {
      return held.holder === presence.you;
    }
    // A tab of a size of its own is sized by whoever holds it, not by those who watch.
    if (target.ownSize) {
      return false;
    }
    return !presence.members.some(
      (one) => !one.agent && one.id !== presence.you && one.tab === target.tab,
    );
  };
  const free = () => freeTarget(watched());

  /** The tab this client asked to select and has not yet heard `Selected` for. */
  let pendingSelect: number | undefined;
  /** The tab already settled on since fitting started, or since the watched tab changed. */
  let settledTab: number | undefined;
  /** The held tab and mode last fitted while this member held its lease. */
  let heldFitted: string | undefined;

  /** The room there is for the picture, and how many of the screen's pixels are in one of it. */
  const stage = () =>
    attached === undefined
      ? view && { ...view.stage, scale: view.scale }
      : {
          width: attached.stage.clientWidth,
          height: attached.stage.clientHeight,
          scale: window.devicePixelRatio,
        };

  const scheduleFit = (stillApplies: () => boolean) => {
    if (stage() === undefined) {
      return;
    }
    // Subscribers lay out the selected tab first; its stage may differ from the last
    // tab's. Reading it in this message's stack would fit against the old layout.
    queueMicrotask(() => {
      if (!closed && stillApplies()) {
        fit(false);
      }
    });
  };

  /**
   * Fits the watched target once when this member arrives on a free tab, and whenever this
   * member holds its lease (including when the tab's page mode updates for it). Another
   * member leaving a shared tab does not cause a passive watcher to take and resize it.
   */
  const follow = () => {
    const target = watched();
    if (target === undefined) {
      settledTab = undefined;
      heldFitted = undefined;
      return;
    }
    if (!fitting || stage() === undefined || !isLookedAt() || snapshot.presence === undefined) {
      return;
    }
    if (holdsTab(target)) {
      settledTab = target.tab;
      const key = `${target.tab} ${target.mobile}`;
      if (key !== heldFitted) {
        heldFitted = key;
        scheduleFit(() => fitting && isLookedAt() && heldFitted === key);
      }
      return;
    }
    heldFitted = undefined;
    if (settledTab === target.tab) {
      return;
    }
    settledTab = target.tab;
    if (free()) {
      const arrived = target.tab;
      scheduleFit(() => fitting && isLookedAt() && settledTab === arrived && free());
    }
  };

  /** Fits the watched target as on arriving: another may have sized it meanwhile. */
  const arrive = () => {
    settledTab = undefined;
    heldFitted = undefined;
    follow();
  };

  /**
   * Gives `target` the size of the stage, while the viewport is to fit it.
   * `unasked` is for what no one chose just now, such as the window changing its size.
   */
  const fitTarget = (target: Target, unasked: boolean, onlyIfChanged: boolean) => {
    const room = stage();
    if (!fitting || room === undefined) {
      return;
    }
    if (unasked && (!isLookedAt() || !freeTarget(target))) {
      return;
    }
    const clientWidth = Math.round(room.width);
    const clientHeight = Math.round(room.height);
    if (clientWidth <= 0 || clientHeight <= 0) {
      return;
    }
    if (target.mobile) {
      // A phone's page has the size of a phone: of this one, where this is one, each of
      // its pixels as many of the screen's as the screen has, up to what is worth sending.
      if (snapshot.phone) {
        const scale = sharpest(room.scale);
        if (
          onlyIfChanged &&
          target.width === clientWidth &&
          target.height === clientHeight &&
          Math.abs(target.scale - scale) < 0.01
        ) {
          return;
        }
        send({ case: "viewport", value: { width: clientWidth, height: clientHeight, scale } });
      } else if (target.mode === "auto") {
        // A tab that goes by its holder is a desktop's once this member holds it, and is
        // fitted then. One that was set to be a phone's keeps the size it has.
        send({ case: "lease", value: { action: LEASE_ACTIONS.take } });
      }
      return;
    }
    // A stage narrower than a browser's window gets has a page of its shape, shown
    // smaller: one of the stage's height would leave bands above and below it.
    const widened = Math.max(1, NARROWEST / clientWidth);
    const width = Math.round(clientWidth * widened);
    const height = Math.round(clientHeight * widened);
    const scale = fitsSharp ? sharpest(room.scale) : target.scale;
    if (
      onlyIfChanged &&
      target.width === width &&
      target.height === height &&
      Math.abs(target.scale - scale) < 0.01
    ) {
      return;
    }
    send({ case: "viewport", value: fitsSharp ? { width, height, scale } : { width, height } });
  };

  const fit = (unasked: boolean) => {
    const target = watched();
    if (target !== undefined) {
      fitTarget(target, unasked, false);
    }
  };

  const namedFile = (file: File) => {
    if (file.name !== "") {
      return file;
    }
    const ext = file.type
      .split("/")[1]
      ?.split("+")[0]
      ?.replace(/[^a-z0-9]/giu, "");
    const name = ext ? `pasted.${ext}` : "pasted";
    return new File([file], name, { type: file.type, lastModified: file.lastModified });
  };

  let dropUploadSeq = 0;

  const listed = async (
    files: readonly File[],
    options?: {
      readonly signal?: AbortSignal;
      readonly cancel?: () => void;
      readonly escToCancel?: boolean;
    },
  ) => {
    const named = files.map(namedFile);
    const id = ++dropUploadSeq;
    const names = named.map((file) => file.name);
    for (const file of named) {
      const refused = Http.tooLarge(file, snapshot.features.uploadMost);
      if (refused !== undefined) {
        dropUploads.emit({ state: "failed", id, files: names, cause: refused });
        throw refused;
      }
    }
    const total = named.reduce((sum, file) => sum + file.size, 0);
    const loadedByFile = named.map(() => 0);
    const cancel = options?.cancel;
    const escToCancel = options?.escToCancel;
    const uploadSignal = options?.signal;
    let settled = false;
    dropUploads.emit({
      state: "uploading",
      id,
      files: names,
      loaded: 0,
      total,
      cancel,
      escToCancel,
    });
    const batch = Effect.all(
      named.map((file, index) =>
        Http.upload(address, file, ({ loaded }) => {
          if (settled || uploadSignal?.aborted === true) {
            return;
          }
          loadedByFile[index] = loaded;
          const sum = loadedByFile.reduce((acc, value) => acc + value, 0);
          dropUploads.emit({
            state: "uploading",
            id,
            files: names,
            loaded: sum,
            total,
            cancel,
            escToCancel,
          });
        }),
      ),
      { concurrency: "unbounded" },
    );
    try {
      const put = await runPromise(
        batch,
        uploadSignal === undefined ? undefined : { signal: uploadSignal },
      );
      settled = true;
      dropUploads.emit({ state: "done", id, files: names });
      const uris = put.map((file) => {
        return `${UrlPath.make`file://${UrlPath.segments(file.path)}`}\r\n`;
      });
      return Clipboard.textForm("text/uri-list", uris.join(""));
    } catch (cause) {
      settled = true;
      if (uploadSignal?.aborted === true) {
        dropUploads.emit({ state: "cancelled", id, files: names });
      } else {
        dropUploads.emit({ state: "failed", id, files: names, cause });
      }
      throw cause;
    }
  };

  const sessionFiles = (paths: readonly string[]) => {
    const uris = paths.map(
      (path) => `${UrlPath.make`file:///files/${UrlPath.segments(path.replace(/^\/+/u, ""))}`}\r\n`,
    );
    return Clipboard.textForm("text/uri-list", uris.join(""));
  };

  const wiring: Input.Wiring = {
    send,
    keyboard,
    way: () => way,
    watched,
    listed,
    sessionFiles,
    dragTargetAccepted: () => (nonDroppablePage() ? false : snapshot.dragTargetAccepted),
    watchedTab: () => snapshot.selected,
    menuAt: (at) => {
      menuAt = at;
    },
    dismissMenu: () => update({ menu: undefined }),
    dragged: dragged.emit,
    touchscreen: () => snapshot.features.touch,
    resized: () => fit(true),
    failed: (what, cause) => {
      runFork(Effect.logWarning(`${what} did not reach the session`, cause));
    },
  };

  const attach = Effect.fn("Session.attach")(function* (surfaces: Input.Surfaces) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const events = new AbortController();
        attached = surfaces;
        surface.attach(surfaces.canvas);
        // The sound plays apart from the picture, and a video with sound waits for a click.
        surfaces.video.muted = true;
        surfaces.video.autoplay = true;
        surfaces.video.playsInline = true;
        surfaces.video.srcObject = stream ?? null;
        surfaces.video.addEventListener("resize", syncDrawn, { signal: events.signal });
        surfaces.video.addEventListener("loadedmetadata", syncDrawn, { signal: events.signal });
        syncDrawn();
        follow();
        return events;
      }),
      (events) =>
        Effect.sync(() => {
          events.abort();
          surfaces.video.srcObject = null;
          if (attached === surfaces) {
            attached = undefined;
            surface.detach();
            update({ drawn: null });
          }
        }),
    );
    yield* Input.wire(surfaces, wiring);
  });

  /** A place on this screen in the watched target's page, by the view that was set. */
  const placed = ({ x, y }: Point) => {
    const target = watched();
    if (view === undefined || target === undefined) {
      return undefined;
    }
    const { picture } = view;
    if (picture.width <= 0 || picture.height <= 0) {
      return undefined;
    }
    return {
      x: (x - picture.x) * (target.width / picture.width),
      y: (y - picture.y) * (target.height / picture.height),
    };
  };
  const { end: endActs, ...acts } = makeActs({
    send,
    keyboard,
    position: placed,
    over: ({ x, y }) => {
      if (view === undefined) {
        return false;
      }
      const { picture } = view;
      return (
        x >= picture.x &&
        y >= picture.y &&
        x < picture.x + picture.width &&
        y < picture.y + picture.height
      );
    },
    menuAt: wiring.menuAt,
    dismissMenu: wiring.dismissMenu,
    dragged: wiring.dragged,
    touchscreen: wiring.touchscreen,
  });
  const drags = makeDrags(wiring);
  const input = inputBeside(acts, drags);
  const within = (at: Point) => {
    const target = watched();
    const place = target === undefined ? undefined : placed(at);
    return (
      target &&
      place && {
        x: Math.min(Math.max(place.x, 0), target.width - 1),
        y: Math.min(Math.max(place.y, 0), target.height - 1),
      }
    );
  };
  const fileDrag = makeFileDrag(drags, within);

  let resizing: ReturnType<typeof setTimeout> | undefined;
  const setView = (next: View | undefined) => {
    const before = view;
    view = next;
    if (next === undefined) {
      drags.cancel();
      fileDrag.leave();
      endActs();
      return;
    }
    if (before === undefined) {
      follow();
      return;
    }
    if (!Equal.equals(before.stage, next.stage) || before.scale !== next.scale) {
      clearTimeout(resizing);
      resizing = setTimeout(() => fit(true), Input.RESIZE_SETTLES_MS);
    }
  };

  const paste = Effect.fn("Session.paste")(function* (given?: readonly ClipboardForm[]) {
    const forms =
      given ??
      (yield* Effect.tryPromise(async () =>
        platform === undefined ? Clipboard.read() : ((await platform.clipboard?.read()) ?? []),
      ).pipe(Effect.orElseSucceed((): readonly ClipboardForm[] => [])));
    if (forms.length === 0) {
      return false;
    }
    send({ case: "clipboard", value: { forms: [...forms] } });
    keyboard.chord(KEY.v);
    return true;
  });

  const setPicture = (change: PictureChange) => {
    const { way: asked, ...changed } = change;
    settings = { ...settings, ...changed };
    updatePicture({ settings });
    if (!socket.isOpen()) {
      // The picture starts with these once the socket opens.
      if (asked !== undefined && ways.includes(asked)) {
        way = asked;
        updatePicture({ way });
      }
      return;
    }
    // Asked for again, a way that failed is tried again.
    const again = snapshot.picture.failure !== undefined;
    if (asked !== undefined && (asked !== way || again) && ways.includes(asked)) {
      way = asked;
      runFork(start());
      return;
    }
    runFork(hello());
  };

  // What this client is used from changes as its window does: a phone turned on its side
  // is still one, a window made narrow under a mouse is none.
  if (
    platform === undefined &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    const coarse = window.matchMedia("(pointer: coarse)");
    const looked = () => {
      const phone = onPhone();
      if (phone === snapshot.phone) {
        return;
      }
      update({ phone });
      socket.send({ case: "device", value: { phone } });
      arrive();
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        window.addEventListener("resize", looked);
        coarse.addEventListener("change", looked);
      }),
      () =>
        Effect.sync(() => {
          window.removeEventListener("resize", looked);
          coarse.removeEventListener("change", looked);
        }),
    );
  }

  if (typeof document !== "undefined") {
    runFork(
      Stream.fromEventListener(document, "visibilitychange").pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            if (isLookedAt()) {
              follow();
            }
          }),
        ),
      ),
    );
  }

  // Registered last, so that it runs first: nothing that ends after it starts anything.
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
      clearTimeout(unmuting);
      clearTimeout(resizing);
      endActs();
      // A socket that closed by itself has said why.
      if (snapshot.connection.state !== "closed") {
        update({ connection: { state: "closed" } });
      }
      update({ menu: undefined });
    }),
  );

  return {
    store: { get: () => snapshot, subscribe },
    snapshot: Effect.sync(() => snapshot),
    changes: Stream.callback<Snapshot>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          Queue.offerUnsafe(queue, snapshot);
          return subscribe(() => Queue.offerUnsafe(queue, snapshot));
        }),
        (unsubscribe) => Effect.sync(unsubscribe),
      ),
    ),
    clipboard: clipboard.stream,
    onClipboard: clipboard.listen,
    dropUploads: dropUploads.stream,
    onDropUpload: dropUploads.listen,
    failures: failures.stream,
    onFailure: failures.listen,
    dragged: dragged.stream,
    onDragged: dragged.listen,
    onPointer: pointer.listen,
    onStroke: stroke.listen,
    rest: Effect.gen(function* () {
      if (closed || resting) {
        return;
      }
      resting = true;
      keyboard.releaseAll();
      sound.turn(false);
      yield* stop();
      // Woken meanwhile, it has said hello already.
      if (resting) {
        send({ case: "rest", value: {} });
      }
    }),
    wake: (tab) =>
      Effect.suspend(() => {
        if (closed || !resting) {
          return Effect.void;
        }
        resting = false;
        firstTab = tab ?? snapshot.selected;
        sound.turn(sounds);
        // Who is in it is told anew once this member is again: its tab is fitted then.
        update({ presence: undefined });
        arrive();
        return start();
      }),
    follow: (member) =>
      Effect.sync(() =>
        send({
          case: "follow",
          value: member === undefined ? {} : { member: BigInt(member) },
        }),
      ),
    draw: (stroke, phase, at) =>
      Effect.sync(() =>
        send({ case: "draw", value: { stroke, phase: STROKE_PHASE[phase], x: at.x, y: at.y } }),
      ),
    point: (at) =>
      Effect.sync(() => send({ case: "pointing", value: at === undefined ? {} : { at } })),

    select: (tab) =>
      Effect.sync(() => {
        if (snapshot.selected === tab && pendingSelect === undefined) {
          const following = snapshot.presence?.members.some(
            (member) => member.id === snapshot.presence?.you && member.follows !== undefined,
          );
          if (following) {
            send({ case: "select", value: { tab } });
          }
          return;
        }
        if (pendingSelect === tab) {
          return;
        }
        const target = snapshot.targets.find((one) => one.tab === tab);
        if (target !== undefined) {
          pendingSelect = tab;
        }
        send({ case: "select", value: { tab } });
        // Pipeline viewport fit directly behind `Select` on the ordered socket so a tab
        // whose size drifted while in the background starts resizing in the first RTT.
        if (
          target !== undefined &&
          fitting &&
          stage() !== undefined &&
          isLookedAt() &&
          snapshot.presence !== undefined
        ) {
          const current = watched();
          if (
            (current === undefined || target.mobile === current.mobile) &&
            (holdsTab(target) || freeTarget(target))
          ) {
            settledTab = target.tab;
            if (holdsTab(target)) {
              heldFitted = `${target.tab} ${target.mobile}`;
            }
            fitTarget(target, false, true);
          }
        }
      }),
    go: (to, { newTab = false, after } = {}) =>
      Effect.sync(() => {
        const destination =
          "url" in to
            ? { case: "url" as const, value: to.url }
            : { case: "along" as const, value: ALONGS[to.along] };
        send({
          case: "go",
          value:
            after === undefined ? { to: destination, newTab } : { to: destination, newTab, after },
        });
      }),
    newTab: Effect.sync(() =>
      send({ case: "go", value: { to: { case: "url", value: "" }, newTab: true } }),
    ),
    closeTab: (tab) => Effect.sync(() => send({ case: "close", value: { tab } })),
    moveTab: (tab, before) =>
      Effect.sync(() => {
        const next = reorderTargets(snapshot.targets, tab, before);
        if (next === undefined) {
          return;
        }
        if (snapshot.connection.state === "open" && snapshot.features.tabs.write) {
          update({ targets: next });
        }
        send({ case: "moveTab", value: before === undefined ? { tab } : { tab, before } });
      }),
    setAutoClose: (tab, after) =>
      Effect.sync(() =>
        send({
          case: "setAutoClose",
          value: after === undefined ? { tab } : { tab, after },
        }),
      ),
    setViewport: (viewport, options) =>
      Effect.sync(() => {
        fitting = viewport === "fit";
        fitsSharp = fitting && options?.sharp === true;
        update({ fit: fitting });
        // A tab of a size of its own is sized by its holder alone: this member asks for it
        // first, as one who chose a size for it.
        if (watched()?.ownSize === true && options?.whenFree !== true) {
          send({ case: "lease", value: { action: LEASE_ACTIONS.take } });
        }
        if (viewport === "fit") {
          settledTab = undefined;
          heldFitted = undefined;
          if (options?.whenFree === true) {
            follow();
          } else {
            settledTab = watched()?.tab;
            fit(false);
          }
          return;
        }
        settledTab = undefined;
        heldFitted = undefined;
        const { width, height, scale } = viewport;
        send({ case: "viewport", value: { width: pixels(width), height: pixels(height), scale } });
      }),
    setScale: (scale) =>
      Effect.sync(() => {
        const target = watched();
        if (target !== undefined) {
          if (target.ownSize) {
            send({ case: "lease", value: { action: LEASE_ACTIONS.take } });
          }
          const { width, height } = target;
          send({ case: "viewport", value: { width, height, scale } });
        }
      }),
    setMode: (mode) =>
      Effect.sync(() => send({ case: "setMode", value: { mode: PAGE_MODES[mode] } })),
    setPicture: (change) => Effect.sync(() => setPicture(change)),
    setBackground: (next) =>
      Effect.sync(() => {
        if (next === background) {
          return;
        }
        background = next;
        if (next) {
          keyboard.releaseAll();
        }
        socket.send({ case: "background", value: { on: next } });
        if (!next) {
          arrive();
        }
      }),
    setMuted: (tab, muted) =>
      Effect.sync(() => {
        const others = snapshot.muted.filter((one) => one !== tab);
        update({ muted: muted ? [...others, tab] : others });
        tune();
      }),
    lease: (action) =>
      Effect.sync(() => send({ case: "lease", value: { action: LEASE_ACTIONS[action] } })),
    attach,
    onVideo: (listener) => {
      const unsubscribe = video.listen(listener);
      listener(stream);
      return unsubscribe;
    },
    setView: (next) => Effect.sync(() => setView(next)),
    input,
    fileDrag,
    focus: Effect.sync(() => attached?.keys.focus({ preventScroll: true })),
    dismissMenu: Effect.sync(() => update({ menu: undefined })),
    copyPicture: (url) => Effect.sync(() => send({ case: "copyPicture", value: { url } })),
    writeClipboard: (forms) =>
      Effect.sync(() => send({ case: "clipboard", value: { forms: [...forms] } })),
    paste,
    copySelection: Effect.sync(() => keyboard.chord(KEY.c)),
    selectAll: Effect.sync(() => keyboard.chord(KEY.a)),
    copyHere: (forms) =>
      platform === undefined
        ? Effect.promise(() => Clipboard.writeByHand(forms))
        : writeHere(forms),

    upload: (file, onProgress) => {
      const refused = Http.tooLarge(file, snapshot.features.uploadMost);
      return refused === undefined ? Http.upload(address, file, onProgress) : Effect.fail(refused);
    },
    uploads: Http.uploads(address),
    removeUpload: (name) => Http.removeUpload(address, name),
    removeDownload: (name) => Http.removeDownload(address, name),
    chooseFiles: (request, names) =>
      Effect.sync(() =>
        send({ case: "filesChosen", value: { id: BigInt(request), files: [...names] } }),
      ),
    devtoolsUrl: (target) => devtoolsUrl(address, target),
    fileUrl: (path) => fileUrl(address, path),
    screenshotUrl: (tab, width) => screenshotUrl(address, tab, width),
    previewUrl: (tab) => previewUrl(address, tab),
    faviconUrl: (target) => {
      const site = /^https?:\/\/[^/?#]+/u.exec(target.url)?.[0];
      return site === undefined ? undefined : faviconUrl(address, target.tab, site);
    },
    recordings: {
      list: Http.listRecordings(address),
      get: (id) => Http.getRecording(address, id),
      start: (started) => Http.startRecording(address, started),
      stop: (id, options) => Http.stopRecording(address, id, options),
      edit: (id, options) => Http.editRecording(address, id, options),
      retarget: (id, tab) => Http.retargetRecording(address, id, tab),
      annotate: (annotation, id) => Http.annotateRecording(address, annotation, id),
    },
    storageState: {
      export: (asked) => Http.exportStorageState(address, asked),
      import: (state) => Http.importStorageState(address, state),
    },
    pace: {
      get: Http.getPace(address),
      set: (pace) => Http.setPace(address, pace),
    },
    screenshots: {
      list: Http.listScreenshots(address),
      take: (tab) => Http.takeScreenshot(address, tab),
    },
  } satisfies SessionService;
});

/** One session's client, for programs that pass it along as a service. */
export class Session extends Context.Service<Session, SessionService>()(
  "@aperture-browser/session-client/Session",
) {}

/** Connects to a session for as long as the layer lives. */
export const layer = (options: ConnectOptions) => Layer.effect(Session, make(options));
/** The narrowest the session's browser makes a window: asked for less, it stays this wide. */
const NARROWEST = 500;

/** Places `tab` before `before` (or at the end), or undefined when that changes nothing. */
const reorderTargets = (
  targets: readonly Target[],
  tab: number,
  before: number | undefined,
): readonly Target[] | undefined => {
  if (before === tab) {
    return undefined;
  }
  const from = targets.findIndex((target) => target.tab === tab);
  const moved = from < 0 ? undefined : targets[from];
  if (moved === undefined) {
    return undefined;
  }
  const rest = targets.filter((target) => target.tab !== tab);
  if (before === undefined) {
    return from === targets.length - 1 ? undefined : [...rest, moved];
  }
  const at = rest.findIndex((target) => target.tab === before);
  if (at < 0 || at === from) {
    return undefined;
  }
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
};
