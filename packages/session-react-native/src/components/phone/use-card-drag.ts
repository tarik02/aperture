import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import { Animated, PanResponder, useAnimatedValue } from "react-native";
import { makeSpeed, wentBy } from "../../ui/finger.ts";
import { SETTLES, useMove } from "../../ui/motion.tsx";
import { useSheet } from "../../ui/sheet.tsx";
import type { CardPlace } from "./cards.ts";

const SLIDES_MS = 250;
const SWIPE_BEGINS = 10;
const SWIPE_CLOSES = 0.35;
const FLUNG = 0.5;
const GOES_MS = 180;
/** A tab that stays open has its card back after that long. */
const CLOSES_WITHIN_MS = 2000;

export interface CardDragOptions {
  readonly place: CardPlace;
  readonly width: number;
  readonly isDragged: boolean;
  readonly canClose: boolean;
  readonly canMove: boolean;
  readonly onLift: () => void;
  readonly onCarry: (place: CardPlace) => void;
  readonly onDrop: (place: CardPlace) => void;
  readonly onClose: () => void;
}

export function useCardDrag(options: CardDragOptions) {
  const { place, isDragged } = options;
  const move = useMove();
  const { isHeld } = useSheet();
  const x = useAnimatedValue(place.x);
  const y = useAnimatedValue(place.y);
  const swiped = useAnimatedValue(0);
  const now = useRef({ ...options, move });
  now.current = { ...options, move };
  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(back.current), []);

  const slide = useEffectEvent(() => {
    for (const [value, to] of [
      [x, place.x],
      [y, place.y],
    ] as const) {
      move(value, to, { duration: SLIDES_MS, easing: SETTLES });
    }
  });
  useEffect(() => {
    if (!isDragged) {
      slide();
    }
  }, [place.x, place.y, isDragged]);

  const { panHandlers, hold, letGo } = useMemo(() => {
    let from: CardPlace = { x: 0, y: 0 };
    let carried = from;
    let isMoving = false;
    const speed = makeSpeed();
    const goBack = () => now.current.move(swiped, 0, { duration: GOES_MS });
    const end = (by: number) => {
      const { width, onDrop, onClose } = now.current;
      isHeld.current = false;
      if (isMoving) {
        onDrop(carried);
        return;
      }
      const flung = speed.now() * Math.sign(by) > FLUNG;
      if (!flung && Math.abs(by) < width * SWIPE_CLOSES) {
        goBack();
        return;
      }
      now.current.move(swiped, Math.sign(by) * (width + 32), {
        duration: GOES_MS,
        onDone: onClose,
      });
      back.current = setTimeout(goBack, CLOSES_WITHIN_MS);
    };
    const responder = PanResponder.create({
      onStartShouldSetPanResponderCapture: () => {
        isHeld.current = false;
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_event, { dx, dy }) => {
        // Told before the press below is let go, which ends the hold.
        isMoving = isHeld.current;
        return isMoving
          ? now.current.canMove
          : now.current.canClose && Math.abs(dx) > SWIPE_BEGINS && Math.abs(dx) > Math.abs(dy);
      },
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: () => {
        isHeld.current = isMoving;
        speed.begin();
        from = now.current.place;
        carried = from;
        if (isMoving) {
          x.stopAnimation();
          y.stopAnimation();
          now.current.onLift();
        }
      },
      onPanResponderMove: (_event, { dx, dy }) => {
        if (isMoving) {
          carried = { x: from.x + dx, y: from.y + dy };
          x.setValue(carried.x);
          y.setValue(carried.y);
          now.current.onCarry(carried);
        } else {
          speed.add(dx);
          swiped.setValue(dx);
        }
      },
      onPanResponderRelease: (event, gesture) => {
        const { dx, dy } = wentBy(event, gesture);
        speed.add(dx);
        if (isMoving) {
          carried = { x: from.x + dx, y: from.y + dy };
        }
        end(dx);
      },
      onPanResponderTerminate: () => end(0),
    });
    return {
      panHandlers: responder.panHandlers,
      hold: () => {
        isHeld.current = true;
      },
      letGo: () => {
        isHeld.current = isMoving && isHeld.current;
      },
    };
  }, [x, y, swiped, isHeld]);

  const { width } = options;
  return {
    panHandlers,
    hold,
    letGo,
    style: {
      opacity: swiped.interpolate({
        inputRange: [-width, 0, width],
        outputRange: [0.3, 1, 0.3],
        extrapolate: "clamp",
      }),
      transform: [{ translateX: Animated.add(x, swiped) }, { translateY: y }],
    },
  };
}
