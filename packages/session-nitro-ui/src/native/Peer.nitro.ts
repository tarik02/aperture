import { Android, iOS, type HybridObject } from "nitro-core";
import type { Channel } from "./Channel.nitro.ts";
import type { ChannelOptions, PeerState, TrackKind } from "./media.ts";
import type { Track } from "./Track.nitro.ts";

export * from "#nitro/Peer";

/** One end of a WebRTC connection that receives and does not send. */
@iOS({ language: "swift", implementation: { className: "HybridPeer" } })
@Android({ language: "kotlin", implementation: { className: "HybridPeer" } })
export declare class Peer extends HybridObject {
  public constructor();
  readonly state: PeerState;
  receive(kind: TrackKind): void;
  openChannel(label: string, options: ChannelOptions): Channel;
  createOffer(): Promise<string>;
  /** Gives the offer as it is then. */
  setOffer(sdp: string): Promise<string>;
  setAnswer(sdp: string): Promise<void>;
  setOnState(listener: ((state: PeerState) => void) | undefined): void;
  setOnTrack(listener: ((track: Track) => void) | undefined): void;
  close(): void;
}
