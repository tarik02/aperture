import {
  type ChannelState,
  type ConnectionState,
  type DescriptionType,
  type MediaKind,
  Peer,
  type PeerEvent,
} from "../native/index.cjs";

// The names and the behaviour are those of the WebRTC of a browser, as far as it goes: a
// connection here receives video and sound, and sends on channels.

export interface SessionDescription {
  readonly type: DescriptionType;
  readonly sdp: string;
}

/** A picture of a video, whose pixels are there only while it is being shown. */
export interface Frame {
  /** In pixels. */
  readonly width: number;
  readonly height: number;
  /** Four bytes to a pixel, blue first, with no gaps between rows. */
  readonly pixels: Uint8Array;
  /** How many milliseconds ago it was decoded. */
  readonly age: number;
}

export class MediaStreamTrack {
  readonly id: string;
  readonly kind: MediaKind;
  readonly #peer: Peer;
  #enabled = true;

  constructor(peer: Peer, id: string, kind: MediaKind) {
    this.#peer = peer;
    this.id = id;
    this.kind = kind;
  }

  /** A track that is not enabled is silent, or shows nothing. */
  get enabled() {
    return this.#enabled;
  }

  set enabled(enabled: boolean) {
    this.#enabled = enabled;
    this.#peer.setEnabled(this.id, enabled);
  }

  /**
   * Shows the video's last frame and every one after it, but for those that come while
   * another is being shown. Gives what ends it.
   */
  watch(show: (frame: Frame) => void): () => void {
    let watching = this.#peer.watch(this.id, () =>
      watching?.read((width, height, pixels, age) => show({ width, height, pixels, age })),
    );
    return () => {
      watching?.stop();
      // A notification may already be on its way from the feed's thread.
      watching = null;
    };
  }
}

export class MediaStream {
  readonly #tracks: readonly MediaStreamTrack[];

  constructor(tracks: readonly MediaStreamTrack[] = []) {
    this.#tracks = [...tracks];
  }

  getTracks() {
    return [...this.#tracks];
  }

  getVideoTracks() {
    return this.#tracks.filter((track) => track.kind === "video");
  }
}

export interface DataChannelInit {
  readonly ordered?: boolean;
  readonly maxRetransmits?: number;
}

export class RTCDataChannel extends EventTarget {
  readonly label: string;
  readyState: ChannelState = "connecting";
  readonly #peer: Peer;
  readonly #channel: number;

  constructor(peer: Peer, label: string, { ordered = true, maxRetransmits }: DataChannelInit) {
    super();
    this.#peer = peer;
    this.#channel = peer.openChannel(label, ordered, maxRetransmits);
    this.label = label;
  }

  send(data: Uint8Array) {
    if (this.readyState !== "open") {
      throw new Error(`The channel ${this.label} is ${this.readyState}`);
    }
    this.#peer.send(this.#channel, data);
  }

  /** @internal */
  changed(state: ChannelState) {
    if (state === this.readyState) {
      return;
    }
    this.readyState = state;
    if (state === "open" || state === "closed") {
      this.dispatchEvent(new Event(state === "open" ? "open" : "close"));
    }
  }
}

export class TrackEvent extends Event {
  readonly track: MediaStreamTrack;
  readonly receiver: { readonly track: MediaStreamTrack };
  readonly streams: readonly MediaStream[];

  constructor(track: MediaStreamTrack) {
    super("track");
    this.track = track;
    this.receiver = { track };
    this.streams = [new MediaStream([track])];
  }
}

export class RTCPeerConnection extends EventTarget {
  connectionState: ConnectionState = "new";
  localDescription: SessionDescription | null = null;
  readonly #peer = new Peer((event) => this.#told(event));
  readonly #channels: RTCDataChannel[] = [];

  addTransceiver(kind: MediaKind, { direction }: { readonly direction: "recvonly" }) {
    if (direction !== "recvonly") {
      throw new Error("A connection sends no video and no sound here");
    }
    this.#peer.receive(kind);
  }

  createDataChannel(label: string, init: DataChannelInit = {}) {
    const channel = new RTCDataChannel(this.#peer, label, init);
    this.#channels.push(channel);
    return channel;
  }

  async createOffer(): Promise<SessionDescription> {
    return { type: "offer", sdp: await this.#peer.createOffer() };
  }

  async setLocalDescription(description: SessionDescription) {
    await this.#peer.setLocalDescription(description.type, description.sdp);
    this.localDescription = description;
  }

  async setRemoteDescription({ type, sdp }: SessionDescription) {
    await this.#peer.setRemoteDescription(type, sdp);
  }

  close() {
    if (this.connectionState === "closed") {
      return;
    }
    this.connectionState = "closed";
    for (const channel of this.#channels) {
      channel.changed("closed");
    }
    this.#peer.close();
  }

  #told(event: PeerEvent) {
    // What a connection that is closed by now still had to tell is not heard of.
    if (this.connectionState === "closed") {
      return;
    }
    switch (event.type) {
      case "connection": {
        this.connectionState = event.state;
        this.dispatchEvent(new Event("connectionstatechange"));
        break;
      }
      case "channel": {
        this.#channels[event.channel]?.changed(event.state);
        break;
      }
      case "track": {
        this.dispatchEvent(new TrackEvent(new MediaStreamTrack(this.#peer, event.id, event.kind)));
        break;
      }
    }
  }
}
