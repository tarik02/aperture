import { type Stroke, STROKE_FADES_MS, STROKE_WIDTH } from "@aperture-browser/workbench-core";
import { memo, useEffect, useMemo } from "react";
import { Animated, StyleSheet, useAnimatedValue, View } from "react-native";
import type { Color } from "../../theme/color.ts";
import { EVENLY, useMove, useStill } from "../../ui/motion.tsx";
import { linesOf, type Piece, piecesOf } from "./stroke-lines.ts";

export const StrokeView = memo(function StrokeView({
  stroke: { points, endedAt },
  color,
  scale,
}: {
  readonly stroke: Stroke;
  readonly color: Color;
  readonly scale: number;
}) {
  const isEnded = endedAt !== undefined;
  const isStill = useStill();
  const move = useMove();
  const shown = useAnimatedValue(1);
  useEffect(() => {
    if (isEnded && !isStill) {
      move(shown, 0, { duration: STROKE_FADES_MS, easing: EVENLY });
    }
  }, [isEnded, isStill, move, shown]);
  // Fades as one picture, no larger than it has to be: its lines lie over each other.
  const around = useMemo(
    () => (isEnded ? aroundOf(points, scale) : undefined),
    [isEnded, points, scale],
  );
  return (
    <Animated.View
      needsOffscreenAlphaCompositing={isEnded}
      renderToHardwareTextureAndroid={isEnded}
      style={[styles.stroke, around, { opacity: shown }]}
    >
      <View style={[styles.lines, around && { left: -around.left, top: -around.top }]}>
        {piecesOf(points).map((piece, index) => (
          <PieceView key={index} color={color} piece={piece} scale={scale} />
        ))}
      </View>
    </Animated.View>
  );
});

function aroundOf(points: Stroke["points"], scale: number) {
  const across = points.map(({ x }) => x * scale);
  const down = points.map(({ y }) => y * scale);
  const left = Math.min(...across) - STROKE_WIDTH;
  const top = Math.min(...down) - STROKE_WIDTH;
  return {
    left,
    top,
    width: Math.max(...across) + STROKE_WIDTH - left,
    height: Math.max(...down) + STROKE_WIDTH - top,
  };
}

const PieceView = memo(
  function PieceView({
    piece,
    color,
    scale,
  }: {
    readonly piece: Piece;
    readonly color: Color;
    readonly scale: number;
  }) {
    return linesOf(piece, scale).map(({ x, y, length, turn }, index) => {
      // Placed by its transform alone: a layout goes by whole pixels, and the line would shake.
      const width = Math.ceil(length) + STROKE_WIDTH;
      return (
        <View
          key={index}
          style={[
            styles.line,
            {
              backgroundColor: color,
              transform: [
                { translateX: x - width / 2 },
                { translateY: y - STROKE_WIDTH / 2 },
                { rotate: `${turn}rad` },
              ],
              width,
            },
          ]}
        />
      );
    });
  },
  (before, now) =>
    before.color === now.color &&
    before.scale === now.scale &&
    before.piece.isLast === now.piece.isLast &&
    before.piece.points.length === now.piece.points.length &&
    before.piece.points[0] === now.piece.points[0] &&
    before.piece.points.at(-1) === now.piece.points.at(-1),
);

const styles = StyleSheet.create({
  stroke: { height: "100%", left: 0, position: "absolute", top: 0, width: "100%" },
  lines: { left: 0, position: "absolute", top: 0 },
  line: {
    borderRadius: STROKE_WIDTH / 2,
    height: STROKE_WIDTH,
    left: 0,
    position: "absolute",
    top: 0,
  },
});
