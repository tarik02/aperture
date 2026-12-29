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
import { useEffect, useState } from "react";
import type { LayoutChangeEvent, ViewStyle } from "react-native";
import { type Anchor, useSurface } from "./surface.tsx";

export interface FloatingOptions {
  readonly anchor: Anchor;
  readonly placement: Placement;
  readonly gap?: number | undefined;
  readonly along?: number | undefined;
  readonly margin?: number | undefined;
  readonly keepsSide?: boolean | undefined;
}

export interface Floating {
  readonly style: ViewStyle;
  readonly isPlaced: boolean;
  readonly x: number;
  readonly placement: Placement;
  readonly maxHeight: number;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}

interface Place {
  readonly x: number;
  readonly y: number;
  readonly placement: Placement;
}

const platformOf = (room: Size): Platform => ({
  getElementRects: ({ reference, floating }) => ({
    reference,
    floating: { x: 0, y: 0, ...floating },
  }),
  getClippingRect: () => ({ x: 0, y: 0, ...room }),
  getDimensions: (element) => element,
});

export function useFloating({
  anchor,
  placement,
  gap = 4,
  along = 0,
  margin = 4,
  keepsSide = false,
}: FloatingOptions): Floating {
  const { room } = useSurface();
  const [taken, setTaken] = useState<Size | undefined>(undefined);
  const [place, setPlace] = useState<Place | undefined>(undefined);
  const [maxHeight, setMaxHeight] = useState(room.height);
  const { x, y, width, height } = anchor;

  useEffect(() => {
    if (taken === undefined) {
      return undefined;
    }
    let isWanted = true;
    void computePosition({ x, y, width, height }, taken, {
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
            if (isWanted) {
              setMaxHeight(availableHeight);
            }
          },
        }),
      ],
    }).then((found) => {
      if (isWanted) {
        setPlace({ x: found.x, y: found.y, placement: found.placement });
      }
    });
    return () => {
      isWanted = false;
    };
  }, [x, y, width, height, taken, room, placement, gap, along, margin, keepsSide]);

  return {
    style: {
      position: "absolute",
      left: place?.x ?? 0,
      top: place?.y ?? 0,
      opacity: place === undefined ? 0 : 1,
    },
    isPlaced: place !== undefined,
    x: place?.x ?? 0,
    placement: place?.placement ?? placement,
    maxHeight,
    onLayout: ({ nativeEvent: { layout } }) => {
      if (taken?.width !== layout.width || taken.height !== layout.height) {
        setTaken({ width: layout.width, height: layout.height });
      }
    },
  };
}
