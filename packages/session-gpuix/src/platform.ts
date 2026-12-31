import type { Platform } from "@aperture-browser/session-client";
import { systemClipboard } from "./clipboard.ts";
import * as WebRTC from "./connection.ts";

/** What a session's client needs of a desktop, for `connect` and `keepConnected`. */
export const gpuixPlatform: Platform = {
  // The client uses of these what they have in common with a browser's.
  RTCPeerConnection: WebRTC.RTCPeerConnection as unknown as Platform["RTCPeerConnection"],
  MediaStream: WebRTC.MediaStream as unknown as Platform["MediaStream"],
  clipboard: systemClipboard,
  phone: false,
};

/** The video of a stream that `gpuixPlatform` brought. */
export const videoOf = (stream: MediaStream | undefined) =>
  (stream as unknown as WebRTC.MediaStream | undefined)?.getVideoTracks()[0];
