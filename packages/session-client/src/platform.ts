import type { ClipboardForm, Point, Size } from "./model.ts";

/**
 * What the client takes of where it runs, where that shows no web page. A browser has all
 * of it by itself.
 *
 * The classes are typed as a browser's. Those of a native library are the same by what
 * the client uses of them, though not by their types.
 */
export interface Platform {
  /**
   * Brings the picture and the sound, which are decoded without this client. It hands on
   * the stream of the picture, see `Session.onVideo`. The sound is played by the connection
   * itself, as native libraries do, unless its track is disabled: so a tab is muted.
   */
  readonly RTCPeerConnection: new () => RTCPeerConnection;
  readonly MediaStream: new (tracks: MediaStreamTrack[]) => MediaStream;
  /** Connects to the session. The global one when left out, which not every engine has. */
  readonly WebSocket?: (new (url: string) => WebSocket) | undefined;
  /** The clipboard here; what the session copies is only told of without one. */
  readonly clipboard?: PlatformClipboard | undefined;
  /** This is a phone: a finger points at it and its screen is narrow. */
  readonly phone: boolean;
}

export interface PlatformClipboard {
  /** Puts content on the clipboard, in the forms it takes; false when it takes none. */
  readonly write: (forms: readonly ClipboardForm[]) => Promise<boolean>;
  readonly read: () => Promise<readonly ClipboardForm[]>;
}

/** Where the picture is shown, for a program that shows it itself. */
export interface View {
  /** The room there is for the picture, whose size a fitted viewport follows. */
  readonly stage: Size;
  /** How many of the screen's pixels there are to each of these, for a phone's pages. */
  readonly scale: number;
  /** The place the picture takes. Places of input are from the same origin. */
  readonly picture: Point & Size;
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
