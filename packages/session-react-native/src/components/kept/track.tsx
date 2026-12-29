import {
  formatDuration,
  type RecordingTrack,
  trackAt,
  type TrackPart,
} from "@aperture-browser/workbench-core";
import { memo, useEffect, useState } from "react";
import {
  Animated,
  type DimensionValue,
  type GestureResponderEvent,
  type PointerEvent,
  StyleSheet,
  useAnimatedValue,
  View,
  type ViewProps,
} from "react-native";
import { useOver } from "../../over.ts";
import { TOUCHED } from "../../platform.ts";
import { type Color, fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { EVENLY, useMove } from "../../ui/motion.tsx";
import { Text } from "../../ui/text.tsx";
import { TICK_MS } from "../../workbench/playback.ts";

const CALL: Color = "#00a6f4";
const CAPTION: Color = "#fe9a00";
const STEP = 5;
const TIP_WIDTH = 256;
const TIP_FROM_EDGE = 64;

export interface TrackProps {
  readonly track: RecordingTrack;
  /** In seconds, as `time` is. */
  readonly duration: number;
  readonly time: number;
  readonly isPlaying: boolean;
  readonly onSeek: ((time: number) => void) | undefined;
}

export function Track({ track, duration, time, isPlaying, onSeek }: TrackProps) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const [pointed, setPointed] = useState<number | undefined>(undefined);
  const [isPressed, setPressed] = useState(false);
  const total = Math.max(duration * 1000, 1);
  const x = Math.min(Math.max((time * 1000) / total, 0), 1) * width;

  const move = useMove();
  const at = useAnimatedValue(0);
  useEffect(
    () => move(at, x, { duration: isPlaying ? TICK_MS : 0, easing: EVENLY }),
    [at, isPlaying, move, x],
  );

  const point = (to: number, isSought: boolean) => {
    const ms = Math.min(Math.max(to / Math.max(width, 1), 0), 1) * total;
    setPointed(ms);
    if (isSought) {
      onSeek?.(ms / 1000);
    }
  };
  const touched = ({ nativeEvent }: GestureResponderEvent) => point(nativeEvent.locationX, true);
  const left = () => setPointed(undefined);
  const over = useOver((isOver) => {
    if (!isOver) {
      left();
    }
  });
  const pressed = (isNow: boolean) => (event: PointerEvent) => {
    setPressed(isNow);
    if (isNow) {
      point(event.nativeEvent.offsetX, true);
    }
  };
  const input: ViewProps = TOUCHED
    ? {
        onStartShouldSetResponder: () => true,
        onResponderTerminationRequest: () => false,
        onResponderGrant: touched,
        onResponderMove: touched,
        onResponderRelease: left,
        onResponderTerminate: left,
      }
    : {
        onPointerDown: pressed(true),
        onPointerUp: pressed(false),
        onPointerEnter: over.enter,
        onPointerLeave: over.leave,
        onPointerMove: ({ nativeEvent }) => {
          over.enter();
          point(nativeEvent.offsetX, isPressed);
        },
      };

  return (
    <View
      accessible
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      accessibilityLabel="Position in the recording"
      accessibilityRole="adjustable"
      accessibilityValue={{ text: formatDuration(time * 1000) }}
      style={styles.track}
      onAccessibilityAction={({ nativeEvent: { actionName } }) =>
        onSeek?.(
          Math.min(Math.max(time + (actionName === "increment" ? STEP : -STEP), 0), duration),
        )
      }
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      {...input}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Happened total={total} track={track} />
        <View style={[styles.rail, { backgroundColor: fade(colors.foreground, 0.15) }]}>
          <Stretches total={total} track={track} />
          <Animated.View
            style={[
              styles.played,
              {
                backgroundColor: fade(colors.primary, 0.7),
                left: -width,
                transform: [{ translateX: at }],
                width,
              },
            ]}
          />
        </View>
        <Animated.View
          style={[
            styles.thumb,
            { backgroundColor: colors.primary, transform: [{ translateX: at }] },
          ]}
        />
        <Marks total={total} track={track} />
        {pointed === undefined ? null : (
          <Tip at={pointed} total={total} track={track} width={width} />
        )}
      </View>
    </View>
  );
}

interface PartsProps {
  readonly track: RecordingTrack;
  /** In milliseconds, as the parts are. */
  readonly total: number;
}

const share = (ms: number, total: number): DimensionValue =>
  `${Math.min(Math.max(ms / total, 0), 1) * 100}%`;

const placeOf = ({ start, end }: TrackPart, total: number) => ({
  left: share(start, total),
  width: share(end - start, total),
});

const Happened = memo(function Happened({ track, total }: PartsProps) {
  const { colors } = useTheme();
  return (
    <>
      {track.runs.map((run, index) => (
        <View
          key={index}
          style={[
            styles.run,
            placeOf(run, total),
            { backgroundColor: fade(colors.foreground, 0.35) },
          ]}
        />
      ))}
      {track.calls.map((call, index) => (
        <View
          key={index}
          style={[
            styles.call,
            placeOf(call, total),
            { backgroundColor: call.isFailed ? colors.destructive : CALL },
          ]}
        />
      ))}
    </>
  );
});

const Stretches = memo(function Stretches({ track, total }: PartsProps) {
  const { colors } = useTheme();
  return track.stretches.map((stretch, index) => (
    <View
      key={index}
      style={[
        styles.stretch,
        placeOf(stretch, total),
        { backgroundColor: stretch.isCut ? fade(colors.foreground, 0.35) : fade(CAPTION, 0.6) },
      ]}
    />
  ));
});

const Marks = memo(function Marks({ track, total }: PartsProps) {
  const { colors } = useTheme();
  return track.marks.map((mark, index) => (
    <View
      key={index}
      style={[
        styles.mark,
        {
          backgroundColor: mark.kind === "caption" ? CAPTION : fade(colors.foreground, 0.7),
          boxShadow: `0 0 0 1px ${colors.background}`,
          left: share(mark.start, total),
        },
      ]}
    />
  ));
});

function Tip({
  track,
  total,
  at,
  width,
}: PartsProps & { readonly at: number; readonly width: number }) {
  const { colors, radii } = useTheme();
  const { told, stretch } = trackAt(track, at, total);
  const middle = Math.min(
    Math.max((at / total) * width, TIP_FROM_EDGE),
    Math.max(width - TIP_FROM_EDGE, TIP_FROM_EDGE),
  );
  return (
    <View style={[styles.tipPlace, { left: middle - TIP_WIDTH / 2 }]}>
      <View
        style={[
          styles.tip,
          {
            backgroundColor: colors.popover,
            borderColor: fade(colors.foreground, 0.1),
            borderRadius: radii.md,
          },
        ]}
      >
        <Text size="xs" style={styles.time} tone="mutedForeground">
          {formatDuration(at)}
        </Text>
        {told.map(({ label, lasts }, index) => (
          <Text key={index} lines={1} size="xs" tone="popoverForeground">
            {lasts === undefined ? label : `${label} · ${lasts}`}
          </Text>
        ))}
        {stretch === undefined ? null : (
          <Text size="xs" tone="mutedForeground">
            {stretch}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flex: 1, height: 36 },
  run: { borderRadius: 1, height: 2, minWidth: 2, position: "absolute", top: 6 },
  call: { borderRadius: 2, height: 4, minWidth: 4, position: "absolute", top: 10 },
  rail: {
    borderRadius: 2,
    height: 4,
    left: 0,
    overflow: "hidden",
    position: "absolute",
    right: 0,
    top: 20,
  },
  stretch: { bottom: 0, position: "absolute", top: 0 },
  played: { bottom: 0, position: "absolute", top: 0 },
  thumb: { borderRadius: 1, height: 16, left: -1, position: "absolute", top: 14, width: 2 },
  mark: { borderRadius: 4, height: 8, marginLeft: -4, position: "absolute", top: 18, width: 8 },
  tipPlace: {
    alignItems: "center",
    bottom: "100%",
    marginBottom: 4,
    position: "absolute",
    width: TIP_WIDTH,
  },
  tip: {
    borderWidth: 1,
    boxShadow: "0 4px 6px rgba(0, 0, 0, 0.1)",
    gap: 2,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  time: { fontVariant: ["tabular-nums"] },
});
