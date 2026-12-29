import type { Size } from "@aperture-browser/session-client";
import type { ComponentType } from "react";
import type { StyleProp, ViewStyle } from "react-native";

/** A video of the session. */
export interface VideoSource {
  /**
   * It lets whoever has it at the file: give it to the player, and neither to a log nor to
   * what the system shows of what is played.
   */
  readonly uri: string;
}

interface Listening {
  remove(): void;
}

/** Times are in seconds. */
export interface VideoPlayer {
  readonly playing: boolean;
  currentTime: number;
  muted: boolean;
  /** How often `timeUpdate` comes while it plays. */
  timeUpdateEventInterval: number;
  play(): void;
  pause(): void;
  addListener(
    name: "playingChange",
    listener: (event: { readonly isPlaying: boolean }) => void,
  ): Listening;
  addListener(
    name: "timeUpdate",
    listener: (event: { readonly currentTime: number }) => void,
  ): Listening;
  addListener(
    name: "sourceLoad",
    listener: (event: {
      readonly duration: number;
      readonly availableVideoTracks: readonly { readonly size: Size }[];
    }) => void,
  ): Listening;
  addListener(
    name: "statusChange",
    listener: (event: { readonly status: string }) => void,
  ): Listening;
}

export interface PlayerViewProps {
  // oxlint-disable-next-line typescript/no-explicit-any -- Each library has a player of its own type.
  readonly player?: any;
  readonly nativeControls?: boolean | undefined;
  readonly contentFit?: "contain" | "cover" | "fill" | undefined;
  /** For Android, where the usual one is below the window and not among the other views. */
  readonly surfaceType?: "textureView" | "surfaceView" | undefined;
  readonly style?: StyleProp<ViewStyle>;
}

/** What plays a recording, as `expo-video` does. */
export interface NativePlayer {
  readonly useVideoPlayer: (
    source: VideoSource,
    setup: (player: VideoPlayer) => void,
  ) => VideoPlayer;
  readonly VideoView: ComponentType<PlayerViewProps>;
}
