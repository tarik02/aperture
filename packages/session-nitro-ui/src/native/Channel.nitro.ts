import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/Channel";

@iOS({ language: "swift", implementation: { className: "HybridChannel" } })
@Android({ language: "kotlin", implementation: { className: "HybridChannel" } })
export declare class Channel extends HybridObject {
  readonly isOpen: boolean;
  /**
   * Messages leave in the order they are given; one that is given while it is not open is lost.
   * It is asked for at once: a Swift module beside the renderer can be given no `ArrayBuffer`,
   * as the headers of both would tell C++ of that type.
   */
  send(message: () => ArrayBuffer): void;
}
