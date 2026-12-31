export declare class Peer {
  constructor(tell: (event: PeerEvent) => void)
  /** Asks for a track of the other side. */
  receive(kind: MediaKind): void
  /**
   * Opens a channel and gives its number. Lost messages are sent again until they arrive
   * where `maxRetransmits` is left out.
   */
  openChannel(label: string, ordered: boolean, maxRetransmits?: number | undefined | null): number
  send(channel: number, data: Uint8Array): void
  createOffer(): Promise<string>
  setLocalDescription(kind: DescriptionType, sdp: string): Promise<void>
  setRemoteDescription(kind: DescriptionType, sdp: string): Promise<void>
  /** A track that is not enabled is silent, or shows nothing. */
  setEnabled(track: string, enabled: boolean): void
  /**
   * Looks at a video track, and hears whenever there is another picture to read; none where
   * the connection has no such track any more.
   */
  watch(track: string, tell: () => void): Watching | null
  close(): void
}

/** Somebody who looks at a video track, until `stop`. */
export declare class Watching {
  /**
   * Shows the latest picture, if there is one: its pixels, blue first, are there within the
   * call alone, and are written over after it. `age` is how many milliseconds ago it was
   * decoded.
   */
  read(show: (width: number, height: number, pixels: Buffer, age: number) => void): void
  stop(): void
}

export type ChannelState = 'connecting' | 'open' | 'closing' | 'closed'

/** Each form that is there, or that is to be. */
export interface ClipboardContent {
  text?: string
  html?: string
  png?: Buffer
}

export type ConnectionState = 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed'

export type DescriptionType = 'offer' | 'answer'

export type MediaKind = 'audio' | 'video'

/** What becomes of a connection, told from its own threads. */
export type PeerEvent =
  | { type: 'connection'; state: ConnectionState }
  | { type: 'channel'; channel: number; state: ChannelState }
  | { type: 'track'; id: string; kind: MediaKind }

export declare function readClipboard(): Promise<ClipboardContent>

/**
 * Puts a picture on the clipboard, or else text and its marks: it takes no more at once.
 * False when there is none of them.
 */
export declare function writeClipboard(content: ClipboardContent): Promise<boolean>
