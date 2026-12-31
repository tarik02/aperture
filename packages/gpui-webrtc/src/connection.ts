import { Listeners } from "./listeners.ts";
import Native from "./NativeGpuiWebrtc.ts";

// The names and the behaviour are those of the WebRTC of a browser, as far as it goes: a
// connection here receives video and sound, and sends on channels.

export interface SessionDescription {
  readonly type: "offer" | "answer";
  readonly sdp: string;
}

export type ConnectionState =
  | "new"
  | "connecting"
  | "connected"
  | "disconnected"
  | "failed"
  | "closed";

export class MediaStreamTrack {
  readonly id: string;
  readonly kind: "audio" | "video";
  readonly #peer: number;
  #enabled = true;

  constructor(peer: number, id: string, kind: "audio" | "video") {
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
    Native.setEnabled(this.#peer, this.id, enabled);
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

  /** What `RTCView` shows the stream's video by. */
  toURL() {
    return this.#tracks.find((track) => track.kind === "video")?.id ?? "";
  }
}

export interface DataChannelInit {
  readonly ordered?: boolean;
  readonly maxRetransmits?: number;
}

export class RTCDataChannel extends Listeners<{ readonly open: object; readonly close: object }> {
  readonly label: string;
  readyState = "connecting";
  readonly #peer: number;
  readonly #channel: number;

  constructor(peer: number, channel: number, label: string) {
    super();
    this.#peer = peer;
    this.#channel = channel;
    this.label = label;
  }

  send(data: ArrayBuffer | Uint8Array) {
    if (this.readyState !== "open") {
      throw new Error(`The channel ${this.label} is ${this.readyState}`);
    }
    Native.send(this.#peer, this.#channel, data instanceof ArrayBuffer ? data : bytesOf(data));
  }

  /** @internal */
  changed(state: string) {
    this.readyState = state;
    if (state === "open") {
      this.tell("open", {});
    }
    if (state === "closed") {
      this.tell("close", {});
    }
  }
}

/** The bytes alone, which may be a part of a larger buffer. */
const bytesOf = (data: Uint8Array): ArrayBuffer => {
  const bytes = new ArrayBuffer(data.byteLength);
  new Uint8Array(bytes).set(data);
  return bytes;
};

export interface TrackEvent {
  readonly track: MediaStreamTrack;
  readonly receiver: { readonly track: MediaStreamTrack };
  readonly streams: readonly MediaStream[];
}

/** The connections that are open, by their numbers. */
const open = new Map<number, RTCPeerConnection>();
let connections = 0;

export class RTCPeerConnection extends Listeners<{
  readonly track: TrackEvent;
  readonly connectionstatechange: object;
}> {
  connectionState: ConnectionState = "new";
  localDescription: SessionDescription | null = null;
  readonly #peer: number;
  readonly #channels: RTCDataChannel[] = [];

  constructor() {
    super();
    connections += 1;
    this.#peer = connections;
    Native.open(this.#peer);
    open.set(this.#peer, this);
  }

  addTransceiver(kind: "audio" | "video", { direction }: { readonly direction: "recvonly" }) {
    if (direction !== "recvonly") {
      throw new Error("A connection sends no video and no sound here");
    }
    Native.receive(this.#peer, kind);
  }

  createDataChannel(label: string, init: DataChannelInit = {}) {
    const channel = new RTCDataChannel(this.#peer, this.#channels.length, label);
    Native.openChannel(
      this.#peer,
      this.#channels.length,
      label,
      init.ordered ?? true,
      init.maxRetransmits ?? null,
    );
    this.#channels.push(channel);
    return channel;
  }

  async createOffer(): Promise<SessionDescription> {
    return { type: "offer", sdp: await Native.offer(this.#peer) };
  }

  async setLocalDescription(description: SessionDescription) {
    await Native.setLocal(this.#peer, description.type, description.sdp);
    this.localDescription = description;
  }

  async setRemoteDescription({ type, sdp }: SessionDescription) {
    await Native.setRemote(this.#peer, type, sdp);
  }

  close() {
    if (!open.delete(this.#peer)) {
      return;
    }
    this.connectionState = "closed";
    for (const channel of this.#channels) {
      channel.changed("closed");
    }
    Native.close(this.#peer);
  }

  /** @internal */
  changed(state: ConnectionState) {
    this.connectionState = state;
    this.tell("connectionstatechange", {});
  }

  /** @internal */
  channelChanged(channel: number, state: string) {
    this.#channels[channel]?.changed(state);
  }

  /** @internal */
  arrived(id: string, kind: "audio" | "video") {
    const track = new MediaStreamTrack(this.#peer, id, kind);
    this.tell("track", { track, receiver: { track }, streams: [new MediaStream([track])] });
  }
}

// What a connection that is closed by now still had to tell finds none here.
Native.onState(({ peer, state }) => open.get(peer)?.changed(state as ConnectionState));
Native.onTrack(({ peer, id, kind }) =>
  open.get(peer)?.arrived(id, kind === "audio" ? "audio" : "video"),
);
Native.onChannel(({ peer, channel, state }) => open.get(peer)?.channelChanged(channel, state));
