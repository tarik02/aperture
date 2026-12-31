import type { Platform, PlatformClipboard } from "@aperture-browser/session-client";
import { Device } from "./native/Device.nitro.ts";
import type { Track } from "./native/Track.nitro.ts";
import { SessionSocket } from "./web-socket.ts";
import { PeerConnection, PeerStream } from "./webrtc.ts";

export interface PlatformParts {
  /** NitroUI has no clipboard: without one of the app nothing is copied or pasted. */
  readonly clipboard?: PlatformClipboard | undefined;
  /** Whether this is a phone; by its screen when left out. */
  readonly phone?: boolean | undefined;
}

/** What a session's client needs of where it runs, for `connect` and `keepConnected`. */
export const nitroPlatform = ({ clipboard, phone }: PlatformParts = {}): Platform => ({
  // The client uses of these what they have in common with a browser's.
  RTCPeerConnection: PeerConnection as unknown as Platform["RTCPeerConnection"],
  MediaStream: PeerStream as unknown as Platform["MediaStream"],
  WebSocket: SessionSocket as unknown as Platform["WebSocket"],
  phone: phone ?? Device.isPhone,
  clipboard,
});

/** The video of a stream that came of this platform. */
export const videoOf = (stream: MediaStream | undefined): Track | undefined =>
  stream instanceof PeerStream ? stream.video : undefined;
