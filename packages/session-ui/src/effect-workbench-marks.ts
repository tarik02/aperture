import type { StrokePoint } from "@aperture-browser/session-client";
import { Context, Effect, PubSub, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import { WorkbenchSession } from "./effect-workbench-browser.ts";
import { memberColor } from "./effect-workbench-presence.ts";

export class WorkbenchInk extends Context.Service<WorkbenchInk, PubSub.PubSub<StrokePoint>>()(
  "workbench/Ink",
) {}

interface Stroke {
  readonly member: number;
  readonly id: number;
  points: StrokePoint[];
  ended: number | undefined;
}

const FADE_MS = 7000;
const MAX_POINTS = 2048;

export const PaintMarks = Mount.make("PaintWorkbenchMarks", {}, (canvas: HTMLCanvasElement) =>
  Effect.gen(function* () {
    const session = yield* WorkbenchSession;
    const local = yield* WorkbenchInk;
    const browser = canvas.ownerDocument.defaultView;
    const context = canvas.getContext("2d");
    if (browser === null || context === null) return Component.noop;

    let strokes: Stroke[] = [];
    let frame: number | undefined;
    const paint = (now: number) => {
      frame = undefined;
      const snapshot = session.getSnapshot();
      const tab = snapshot.targets.find((one) => one.tab === snapshot.selected);
      if (tab === undefined || tab.width <= 0) return;
      const bounds = canvas.getBoundingClientRect();
      const pixels = browser.devicePixelRatio;
      const width = Math.round(bounds.width * pixels);
      const height = Math.round(bounds.height * pixels);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.resetTransform();
      context.clearRect(0, 0, width, height);
      if (width === 0 || height === 0) return;

      const scale = width / tab.width;
      const members = snapshot.presence?.members ?? [];
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.lineCap = "round";
      context.lineJoin = "round";
      context.lineWidth = (4 * pixels) / scale;
      for (const stroke of strokes) {
        const member = members.find((one) => one.id === stroke.member);
        if (member === undefined) stroke.ended ??= now;
      }
      strokes = strokes.filter(
        (stroke) => stroke.ended === undefined || now - stroke.ended < FADE_MS,
      );
      for (const stroke of strokes) {
        const [first, ...later] = stroke.points;
        if (first === undefined) continue;
        const member = members.find((one) => one.id === stroke.member);
        const color = member === undefined ? "oklch(0.55 0.02 260)" : memberColor(member);
        context.globalAlpha = stroke.ended === undefined ? 1 : 1 - (now - stroke.ended) / FADE_MS;
        context.strokeStyle = color;
        context.fillStyle = color;
        context.beginPath();
        if (later.length === 0) {
          context.arc(first.x, first.y, context.lineWidth / 2, 0, Math.PI * 2);
          context.fill();
        } else {
          context.moveTo(first.x, first.y);
          let previous = first;
          for (const point of later) {
            context.quadraticCurveTo(
              previous.x,
              previous.y,
              (previous.x + point.x) / 2,
              (previous.y + point.y) / 2,
            );
            previous = point;
          }
          context.lineTo(previous.x, previous.y);
          context.stroke();
        }
      }
      if (strokes.length > 0) requestPaint();
    };

    const requestPaint = () => {
      frame ??= browser.requestAnimationFrame(paint);
    };

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (frame !== undefined) browser.cancelAnimationFrame(frame);
      }),
    );

    return yield* Stream.runForEach(
      Stream.merge(session.effect.strokes, Stream.fromPubSub(local)),
      (point) =>
        Effect.sync(() => {
          let stroke = strokes.find(
            (one) =>
              one.member === point.member && one.id === point.stroke && one.ended === undefined,
          );
          if (stroke === undefined) {
            stroke = { member: point.member, id: point.stroke, points: [], ended: undefined };
            strokes.push(stroke);
          }
          stroke.points.push(point);
          if (stroke.points.length > MAX_POINTS)
            stroke.points = stroke.points.filter((_, i) => i % 2 === 0);
          if (point.phase === "end") stroke.ended = browser.performance.now();
          requestPaint();
        }),
    ).pipe(Effect.as(Component.noop));
  }),
);
