import { Listeners } from "./listeners.ts";
import type { Channel } from "./native/Channel.nitro.ts";
import type { ChannelOptions, PeerState, TrackKind } from "./native/media.ts";
import { Peer } from "./native/Peer.nitro.ts";
import type { Track } from "./native/Track.nitro.ts";
import { whole } from "./web-socket.ts";

/** A track, which the client disables to have its sound not heard. */
class PeerTrack {
  constructor(readonly native: Track) {}

  get kind(): TrackKind {
    return this.native.kind;
  }

  get enabled(): boolean {
    return this.native.isEnabled;
  }

  set enabled(isEnabled: boolean) {
    this.native.isEnabled = isEnabled;
  }
}

/** Gives a video to whoever shows it. */
export class PeerStream {
  readonly #tracks: readonly PeerTrack[];

  constructor(tracks: readonly PeerTrack[]) {
    this.#tracks = tracks;
  }

  get video(): Track | undefined {
    return this.#tracks.find(({ kind }) => kind === "video")?.native;
  }
}

class PeerChannel {
  constructor(readonly native: Channel) {}

  get readyState(): RTCDataChannelState {
    return this.native.isOpen ? "open" : "connecting";
  }

  send(message: Uint8Array<ArrayBuffer>): void {
    this.native.send(() => whole(message));
  }
}

interface ConnectionEvents {
  readonly connectionstatechange: object;
  readonly track: { readonly track: PeerTrack; readonly receiver: object };
}

interface Description {
  readonly type: "offer" | "answer";
  readonly sdp: string;
}

/**
 * What the client uses of an `RTCPeerConnection`. Frames are not held back to smooth the
 * picture, as the session asks for that with each: there is nothing to set at a receiver.
 */
export class PeerConnection extends Listeners<ConnectionEvents> {
  localDescription: Description | null = null;
  readonly #native = new Peer();

  constructor() {
    super();
    this.#native.setOnState(() => this.tell("connectionstatechange", {}));
    this.#native.setOnTrack((track) =>
      this.tell("track", { track: new PeerTrack(track), receiver: {} }),
    );
  }

  get connectionState(): PeerState {
    return this.#native.state;
  }

  addTransceiver(kind: TrackKind): void {
    this.#native.receive(kind);
  }

  createDataChannel(label: string, options: ChannelOptions): PeerChannel {
    return new PeerChannel(this.#native.openChannel(label, options));
  }

  async createOffer(): Promise<Description> {
    return { type: "offer", sdp: await this.#native.createOffer() };
  }

  async setLocalDescription({ sdp }: Description): Promise<void> {
    this.localDescription = { type: "offer", sdp: await this.#native.setOffer(sdp) };
  }

  setRemoteDescription({ sdp }: Description): Promise<void> {
    return this.#native.setAnswer(sdp);
  }

  close(): void {
    this.#native.close();
  }
}
