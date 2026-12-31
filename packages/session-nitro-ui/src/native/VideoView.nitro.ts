import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";
import type { Track } from "./Track.nitro.ts";

export * from "#nitro/VideoView";

/** Shows a video over all of itself, each frame as soon as it is there. */
@iOS({ language: "swift", implementation: { className: "HybridVideoView" } })
@Android({ language: "kotlin", implementation: { className: "HybridVideoView" } })
export declare class VideoView extends View {
  public constructor();
  setTrack(track: Track | undefined): void;
}
