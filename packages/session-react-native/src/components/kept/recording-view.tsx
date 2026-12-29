import type { Recording, Size } from "@aperture-browser/session-client";
import {
  formatDuration,
  type Kept,
  keptPreview,
  type RecordingVideo,
  useRecordingVideo,
  useSession,
} from "@aperture-browser/workbench-core";
import { type Ref, useImperativeHandle, useState } from "react";
import { Image, Pressable, StyleSheet, View } from "react-native";
import { TOUCHED } from "../../platform.ts";
import type { NativePlayer } from "../../player.ts";
import { usePlatform } from "../../session.tsx";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Press } from "../../ui/press.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useLayout } from "../../workbench/layout.ts";
import { type Playback, TICK_MS, usePlayback } from "../../workbench/playback.ts";
import {
  Bar,
  BAR_HEIGHT,
  BarButton,
  type BarState,
  SaveButton,
  useKeyboardAfterPress,
} from "./bars.tsx";
import { EditAgain } from "./edit-again.tsx";
import { Track } from "./track.tsx";

export interface RecordingViewHandle {
  readonly toggle: () => void;
  readonly seekBy: (seconds: number) => void;
}

export interface RecordingViewProps {
  readonly ref: Ref<RecordingViewHandle>;
  readonly kept: Extract<Kept, { kind: "recording" }>;
  readonly bar: BarState;
  readonly onSize: (size: Size) => void;
  readonly onPlaying: (isPlaying: boolean) => void;
  readonly onUse: () => void;
  readonly onMenu: (isOpen: boolean) => void;
}

export function RecordingView({ kept, ...view }: RecordingViewProps) {
  const { recording } = kept;
  const session = useSession();
  const { player, files } = usePlatform();
  const video = useRecordingVideo(recording);
  const { url, isRaw, hasEdit } = video;
  const [isMuted, setMuted] = useState(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const preview = keptPreview(kept, session.fileUrl);

  if (player !== undefined && failed !== url) {
    return (
      <Played
        {...view}
        // An edit that was made again is another video.
        key={url}
        isMuted={isMuted}
        player={player}
        preview={preview}
        recording={recording}
        video={video}
        onFailed={() => setFailed(url)}
        onMuted={setMuted}
      />
    );
  }
  const isSaved = files?.save !== undefined;
  return (
    <>
      <Preview isDimmed uri={preview} />
      <View style={styles.middle}>
        <Text color={fade("#ffffff", 0.8)} style={styles.unplayed}>
          {whyNot({
            recording,
            isKnown: player !== undefined,
            isSaved,
            hasChoice: isRaw && hasEdit,
          })}
        </Text>
      </View>
      <PlayerBar
        {...view}
        isMuted={isMuted}
        playback={undefined}
        recording={recording}
        video={video}
        onMuted={undefined}
      />
    </>
  );
}

const whyNot = ({
  recording,
  isKnown,
  isSaved,
  hasChoice,
}: {
  readonly recording: Recording;
  readonly isKnown: boolean;
  readonly isSaved: boolean;
  readonly hasChoice: boolean;
}) => {
  if (!isKnown) {
    return `This app does not play recordings.${isSaved ? " Download this one instead." : ""}`;
  }
  if (recording.failure !== null) {
    return recording.failure;
  }
  if (hasChoice) {
    return `The raw recording cannot be played here. ${isSaved ? "Download it, or watch the edit." : "Watch the edit."}`;
  }
  return `This recording cannot be played here.${isSaved ? " Download it instead." : ""}`;
};

interface PlayerProps extends Omit<RecordingViewProps, "kept" | "ref" | "onSize"> {
  readonly recording: Recording;
  readonly video: RecordingVideo;
  readonly isMuted: boolean;
}

function Played({
  ref,
  player: { useVideoPlayer, VideoView },
  preview,
  onSize,
  onFailed,
  onMuted,
  ...bar
}: PlayerProps &
  Pick<RecordingViewProps, "ref" | "onSize"> & {
    readonly player: NativePlayer;
    readonly preview: string | undefined;
    readonly onFailed: () => void;
    readonly onMuted: (isMuted: boolean) => void;
  }) {
  const { video, isMuted, onPlaying, onUse } = bar;
  const player = useVideoPlayer({ uri: video.url }, (made) => {
    made.timeUpdateEventInterval = TICK_MS / 1000;
  });
  const playback = usePlayback(player, { isMuted, onPlaying, onSize, onFailed });
  const duration = video.duration ?? playback.length;
  const toggle = () => {
    onUse();
    playback.toggle();
  };
  useImperativeHandle(ref, () => ({
    toggle,
    seekBy: (seconds) => playback.seek(Math.min(Math.max(playback.time + seconds, 0), duration)),
  }));
  return (
    <>
      <Preview uri={preview} />
      <VideoView
        contentFit="contain"
        nativeControls={false}
        player={player}
        style={StyleSheet.absoluteFill}
        surfaceType="textureView"
      />
      <Pressable
        accessibilityElementsHidden
        focusable={false}
        importantForAccessibility="no"
        style={StyleSheet.absoluteFill}
        onPress={toggle}
      />
      <PlayerBar {...bar} playback={playback} onMuted={onMuted} />
    </>
  );
}

/** Until the video is there. */
function Preview({
  uri,
  isDimmed = false,
}: {
  readonly uri: string | undefined;
  readonly isDimmed?: boolean;
}) {
  return uri === undefined ? null : (
    <Image
      accessible={false}
      fadeDuration={0}
      resizeMode="contain"
      source={{ uri }}
      style={[StyleSheet.absoluteFill, isDimmed ? styles.dimmed : undefined]}
    />
  );
}

function PlayerBar({
  recording,
  video,
  playback,
  isMuted,
  onMuted,
  bar,
  onUse,
  onMenu,
}: PlayerProps & {
  readonly playback: Playback | undefined;
  readonly onMuted: ((isMuted: boolean) => void) | undefined;
}) {
  const { isPhone } = useLayout();
  const { edges, room } = useSurface();
  const isNarrow = isPhone && room.width < room.height;
  const { isPlaying = false, time = 0, length = 0, toggle, seek } = playback ?? {};
  const duration = video.duration ?? length;
  const track = (
    <Track
      duration={duration}
      isPlaying={isPlaying}
      time={time}
      track={video.track}
      onSeek={
        seek &&
        ((to) => {
          onUse();
          seek(to);
        })
      }
    />
  );
  return (
    <Bar
      {...bar}
      style={[
        styles.foot,
        isPhone && {
          paddingBottom: edges.bottom,
          paddingLeft: edges.left + 8,
          paddingRight: edges.right + 8,
        },
      ]}
    >
      {isNarrow ? <View style={styles.trackRow}>{track}</View> : null}
      <View style={styles.row}>
        <BarButton
          icon={isPlaying ? "pause" : "play"}
          label={isPlaying ? "Pause" : "Play"}
          onPress={toggle}
        />
        <Text size="xs" style={styles.time} tone="mutedForeground">
          {formatDuration(time * 1000)} / {formatDuration(duration * 1000)}
        </Text>
        {isNarrow ? <View style={styles.rest} /> : track}
        {video.hasEdit ? <EditOrRaw isRaw={video.isRaw} onChoose={video.setRaw} /> : null}
        <View style={styles.buttons}>
          <EditAgain recording={recording} onOpenChange={onMenu} />
          <BarButton
            icon={isMuted ? "volumeOff" : "volume"}
            label={isMuted ? "Unmute" : "Mute"}
            onPress={onMuted && (() => onMuted(!isMuted))}
          />
          <SaveButton file={video.file} url={video.url} />
        </View>
      </View>
    </Bar>
  );
}

const CHOICES = [
  { title: "Edit", label: "With the cuts and marks of its edit", isRaw: false },
  { title: "Raw", label: "The video as it was recorded", isRaw: true },
];

function EditOrRaw({
  isRaw,
  onChoose,
}: {
  readonly isRaw: boolean;
  readonly onChoose: (isRaw: boolean) => void;
}) {
  const { colors, radii } = useTheme();
  const pointer = useKeyboardAfterPress();
  return (
    <View
      accessibilityLabel="Which video is played"
      accessibilityRole="radiogroup"
      style={[
        styles.choices,
        { backgroundColor: fade(colors.foreground, 0.1), borderRadius: radii.md },
      ]}
    >
      {CHOICES.map((choice) => {
        const isChosen = choice.isRaw === isRaw;
        return (
          <Press
            key={choice.title}
            label={choice.label}
            pointer={pointer}
            role="radio"
            slop={TOUCHED ? 8 : undefined}
            state={{ checked: isChosen }}
            style={() => [
              styles.choice,
              isChosen && {
                backgroundColor: colors.background,
                boxShadow: "0 1px 2px rgba(0, 0, 0, 0.05)",
              },
            ]}
            onPress={() => onChoose(choice.isRaw)}
          >
            {({ isHovered }) => (
              <Text
                size="xs"
                tone={isChosen || isHovered ? "foreground" : "mutedForeground"}
                weight="500"
              >
                {choice.title}
              </Text>
            )}
          </Press>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  middle: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  unplayed: { maxWidth: 384, textAlign: "center" },
  dimmed: { opacity: 0.3 },
  foot: { bottom: 0, paddingHorizontal: 4 },
  trackRow: { flexDirection: "row", paddingHorizontal: 8, paddingTop: 4 },
  row: { alignItems: "center", flexDirection: "row", gap: 8, height: BAR_HEIGHT },
  time: { fontVariant: ["tabular-nums"] },
  rest: { flex: 1 },
  buttons: { alignItems: "center", flexDirection: "row" },
  choices: { flexDirection: "row", padding: 2 },
  choice: {
    borderRadius: 4,
    height: TOUCHED ? 28 : 20,
    justifyContent: "center",
    paddingHorizontal: TOUCHED ? 10 : 6,
  },
});
