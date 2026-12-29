import type { Size } from "@aperture-browser/session-client";
import {
  computePosition,
  flip,
  offset,
  type Placement,
  type Platform,
  shift,
  size,
} from "@floating-ui/core";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Animated } from "react-native";
import { makeStore, useStore } from "./store.ts";
import { type Anchor, useSurface, type ViewRef } from "./surface.tsx";

export interface FloatingOptions {
  readonly anchor: Anchor;
  readonly placement: Placement;
  readonly gap?: number | undefined;
  readonly along?: number | undefined;
  readonly margin?: number | undefined;
  readonly keepsSide?: boolean | undefined;
}

interface Place {
  readonly x: number;
  readonly y: number;
  readonly placement: Placement;
  readonly maxHeight: number;
}

export interface Floating extends Place {
  readonly ref: RefObject<ViewRef | null>;
  readonly style: {
    readonly position: "absolute";
    readonly left: number | Animated.Value;
    readonly top: number | Animated.Value;
  };
  readonly isPlaced: boolean;
  readonly onLayout: () => void;
}

const sizeOf = (view: ViewRef): Size => {
  const { width, height } = view.getBoundingClientRect();
  return { width, height };
};

const platformOf = (room: Size): Platform => ({
  getElementRects: ({ reference, floating }) => ({
    reference,
    floating: { x: 0, y: 0, ...sizeOf(floating) },
  }),
  getClippingRect: () => ({ x: 0, y: 0, ...room }),
  getDimensions: sizeOf,
});

const isSame = (one: Place | undefined, other: Place) =>
  one?.x === other.x &&
  one.y === other.y &&
  one.placement === other.placement &&
  one.maxHeight === other.maxHeight;

export function useFloating({
  anchor,
  placement,
  gap = 4,
  along = 0,
  margin = 4,
  keepsSide = false,
}: FloatingOptions): Floating {
  const { room } = useSurface();
  const ref = useRef<ViewRef>(null);
  const latest = useRef(0);
  // Not a state, which React may draw a frame later: this it draws at once.
  const [store] = useState(() => makeStore<Place | undefined>(undefined));
  const place = useStore(store);
  const maxHeight = place?.maxHeight ?? room.height;
  const { x, y, width, height } = anchor;

  const put = useCallback(async () => {
    const view = ref.current;
    if (view === null) {
      return;
    }
    latest.current += 1;
    const turn = latest.current;
    let highest = room.height;
    const found = await computePosition({ x, y, width, height }, view, {
      platform: platformOf(room),
      placement,
      middleware: [
        offset({ mainAxis: gap, alignmentAxis: along }),
        ...(keepsSide ? [] : [flip({ padding: margin })]),
        // Over its anchor rather than out of sight, where neither side has room for it.
        shift({ padding: margin, crossAxis: !keepsSide }),
        size({
          padding: margin,
          apply: ({ availableHeight }) => {
            highest = availableHeight;
          },
        }),
      ],
    });
    const next = { x: found.x, y: found.y, placement: found.placement, maxHeight: highest };
    if (turn === latest.current && !isSame(store.get(), next)) {
      store.set(next);
    }
  }, [x, y, width, height, room, placement, gap, along, margin, keepsSide, store]);

  useLayoutEffect(() => {
    void put();
  }, [put, maxHeight]);

  return {
    ref,
    x: place?.x ?? 0,
    y: place?.y ?? 0,
    placement: place?.placement ?? placement,
    maxHeight,
    style: { left: place?.x ?? 0, position: "absolute", top: place?.y ?? 0 },
    isPlaced: place !== undefined,
    onLayout: () => void put(),
  };
}
