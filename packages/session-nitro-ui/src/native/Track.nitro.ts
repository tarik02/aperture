import { Android, iOS, type HybridObject } from "nitro-core";
import type { TrackKind } from "./media.ts";

export * from "#nitro/Track";

/** Sound that is played, or video that a `VideoView` shows, without JavaScript seeing any of it. */
@iOS({ language: "swift", implementation: { className: "HybridTrack" } })
@Android({ language: "kotlin", implementation: { className: "HybridTrack" } })
export declare class Track extends HybridObject {
  readonly id: string;
  readonly kind: TrackKind;
  /** Sound that is not enabled is not heard. */
  isEnabled: boolean;
}
