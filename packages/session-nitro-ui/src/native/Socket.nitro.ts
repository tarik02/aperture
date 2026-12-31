import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/Socket";

/**
 * A WebSocket that tells why it was closed and takes messages of any size, neither of which
 * the one of `nitro-networking` does.
 */
@iOS({ language: "swift", implementation: { className: "HybridSocket" } })
@Android({ language: "kotlin", implementation: { className: "HybridSocket" } })
export declare class Socket extends HybridObject {
  public constructor(url: string);
  /** Connects, and tells all that happens from then on. */
  open(
    onOpen: () => void,
    onText: (message: string) => void,
    onBytes: (message: ArrayBuffer) => void,
    onClose: (code: number, reason: string) => void,
  ): void;
  /** Messages leave in the order they are given. Asked for at once, see `Channel`. */
  send(message: () => ArrayBuffer): void;
  close(): void;
}
