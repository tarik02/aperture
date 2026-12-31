export type TrackKind = "audio" | "video";

export type PeerState = "new" | "connecting" | "connected" | "disconnected" | "failed" | "closed";

export interface ChannelOptions {
  ordered: boolean;
  /** How often a message that was lost is sent again; until it arrives when left out. */
  maxRetransmits?: number;
}
