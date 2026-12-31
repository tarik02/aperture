import { type Pencil, useSessionSnapshot, useStrokes } from "@aperture-browser/workbench-core";
import { useEffect, useEffectEvent } from "react";
import {
  type GestureResponderEvent,
  type PointerEvent,
  StyleSheet,
  View,
  type ViewProps,
} from "react-native";
import { useOver } from "../../over.ts";
import { TOUCHED } from "../../platform.ts";
import { cursorOf } from "../../session-picture.tsx";
import type { Color } from "../../theme/color.ts";
import { useSurface } from "../../ui/surface.tsx";
import { useBackButton } from "../../ui/use-back-button.ts";
import { useWorkbench } from "../../workbench/context.tsx";
import { memberColor } from "../members.tsx";
import { PictureMark } from "../picture-mark.tsx";
import { PicturePlace } from "../picture-place.tsx";
import { StrokeView } from "./stroke-view.tsx";

/** Of a member who left, or whose color is not known yet. */
const UNKNOWN: Color = "#6b727c";

/** What the members draw over the watched tab, and this one while the workbench is told to draw. */
export function MemberStrokes() {
  const { strokes, pencil } = useStrokes();
  const { presence } = useSessionSnapshot();
  const { drawing } = useWorkbench();
  const colorOf = (id: number) => {
    const member = presence?.members.find((one) => one.id === id);
    return member === undefined ? UNKNOWN : memberColor(member);
  };
  return (
    <>
      <PictureMark>
        <PicturePlace>
          {(scale) =>
            strokes.map((stroke) => (
              <StrokeView
                key={`${stroke.member} ${stroke.stroke} ${stroke.beganAt}`}
                color={colorOf(stroke.member)}
                scale={scale}
                stroke={stroke}
              />
            ))
          }
        </PicturePlace>
      </PictureMark>
      {drawing ? (
        <PicturePlace>{(scale) => <PencilInput pencil={pencil} scale={scale} />}</PicturePlace>
      ) : null}
    </>
  );
}

function PencilInput({ pencil, scale }: { readonly pencil: Pencil; readonly scale: number }) {
  const { setDrawing } = useWorkbench();
  const { closeByEscape } = useSurface();
  const stop = () => setDrawing(false);
  useBackButton(stop);
  const stopped = useEffectEvent(stop);
  useEffect(() => closeByEscape(() => stopped()), [closeByEscape]);
  const lifted = () => {
    pencil.end();
    pencil.leave();
  };
  useEffect(
    () => () => {
      pencil.end();
      pencil.leave();
    },
    [pencil],
  );

  const touched = ({ nativeEvent }: GestureResponderEvent) => ({
    x: nativeEvent.locationX / scale,
    y: nativeEvent.locationY / scale,
  });
  const pointed = ({ nativeEvent }: PointerEvent) => ({
    x: nativeEvent.offsetX / scale,
    y: nativeEvent.offsetY / scale,
  });
  const over = useOver((isOver) => {
    if (!isOver) {
      lifted();
    }
  });
  const input: ViewProps = TOUCHED
    ? {
        onStartShouldSetResponder: () => true,
        onResponderTerminationRequest: () => false,
        onResponderGrant: (event) => pencil.begin(touched(event)),
        onResponderMove: (event) => pencil.move(touched(event)),
        onResponderRelease: lifted,
        onResponderTerminate: lifted,
      }
    : {
        onPointerDown: (event) => {
          if (event.nativeEvent.button === 0) {
            pencil.begin(pointed(event));
          }
        },
        onPointerMove: (event) => {
          over.enter();
          pencil.move(pointed(event));
        },
        onPointerUp: (event) => pencil.end(pointed(event)),
        onPointerLeave: over.leave,
      };
  return (
    <View
      accessibilityLabel="Draw over the page"
      style={[StyleSheet.absoluteFill, TOUCHED ? undefined : cursorOf("crosshair")]}
      {...input}
    />
  );
}
