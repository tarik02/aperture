import type { Size } from "@aperture-browser/session-client";
import { useEffect, useEffectEvent, useState } from "react";
import type { VideoPlayer } from "../player.ts";

export const TICK_MS = 100;
const ENDS_WITHIN = 0.1;

/** In seconds. */
export interface Playback {
  readonly isPlaying: boolean;
  readonly time: number;
  /** As the video says, once it is read. */
  readonly length: number;
  readonly toggle: () => void;
  readonly seek: (time: number) => void;
}

export interface PlaybackOptions {
  readonly isMuted: boolean;
  readonly onPlaying: (isPlaying: boolean) => void;
  readonly onSize: (size: Size) => void;
  readonly onFailed: () => void;
}

export function usePlayback(
  player: VideoPlayer,
  { isMuted, ...options }: PlaybackOptions,
): Playback {
  const [isPlaying, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const onPlaying = useEffectEvent(options.onPlaying);
  const onSize = useEffectEvent(options.onSize);
  const onFailed = useEffectEvent(options.onFailed);

  useEffect(() => {
    player.muted = isMuted;
  }, [player, isMuted]);

  useEffect(() => {
    const listening = [
      player.addListener("playingChange", ({ isPlaying: isNow }) => {
        setPlaying(isNow);
        onPlaying(isNow);
      }),
      player.addListener("timeUpdate", ({ currentTime }) => setTime(currentTime)),
      player.addListener("sourceLoad", ({ duration, availableVideoTracks: [track] }) => {
        setLength(Number.isFinite(duration) ? duration : 0);
        if (track !== undefined && track.size.width > 0 && track.size.height > 0) {
          onSize(track.size);
        }
      }),
      player.addListener("statusChange", ({ status }) => {
        if (status === "error") {
          onFailed();
        }
      }),
    ];
    return () => {
      for (const one of listening) {
        one.remove();
      }
    };
  }, [player]);

  const seek = (to: number) => {
    // Android goes on by itself from the end otherwise.
    if (!player.playing) {
      player.pause();
    }
    player.currentTime = to;
    setTime(to);
  };
  return {
    isPlaying,
    time,
    length,
    seek,
    toggle: () => {
      if (player.playing) {
        player.pause();
        return;
      }
      if (length > 0 && time >= length - ENDS_WITHIN) {
        seek(0);
      }
      player.play();
    },
  };
}
