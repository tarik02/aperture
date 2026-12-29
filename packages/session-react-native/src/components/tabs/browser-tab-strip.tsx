import {
  recordingRuns,
  useInputState,
  useSession,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import {
  type ComponentRef,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Animated, ScrollView, StyleSheet, useAnimatedValue, View } from "react-native";
import { TOUCHED } from "../../platform.ts";
import { type Color, fade } from "../../theme/color.ts";
import { SIZES } from "../../theme/sizes.ts";
import { IconButton } from "../../ui/button.tsx";
import { useHoverIntent } from "../../ui/hover-card.tsx";
import { Floats } from "../../ui/floats.tsx";
import { SETTLES, useMove } from "../../ui/motion.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { type WheelEvent, wheelPixels } from "../../wheel.ts";
import { useWorkbench } from "../../workbench/context.tsx";
import { BrowserTab } from "./browser-tab.tsx";
import { placesIn } from "./strip.ts";
import { TabPreview } from "./tab-preview.tsx";
import { SLIDES_MS } from "./use-tab-drag.ts";
import { useTabOrder } from "./use-tab-order.ts";

const NEW_WIDTH = SIZES.small + 4;
const FADES = 20;

export interface BrowserTabStripProps {
  readonly color: Color;
}

export function BrowserTabStrip({ color }: BrowserTabStripProps) {
  const session = useSession();
  const { targets, selected, presence, fileRequests } = useSessionSnapshot();
  const { features, recordings } = useWorkbench();
  const { changes } = useInputState();
  const windowWidth = useSurface().room.width;
  const [width, setWidth] = useState(0);
  const [natural, setNatural] = useState<ReadonlyMap<number, number>>(new Map());
  const { order, dragged, lift, carry, drop } = useTabOrder();
  const [isHeld, setHeld] = useState(false);
  const { hovered, enter, leave, hide } = useHoverIntent<number>();
  const room = Math.max(width - NEW_WIDTH, 0);
  const places = placesIn(
    room,
    windowWidth,
    targets.map(({ tab }) => natural.get(tab) ?? 0),
  );
  const scroll = useStripScroll(room, Math.max(places.taken - room, 0));

  const slides = useJustChanged(order.join(" "));
  const plus = useSlidAlong(Math.min(places.taken, room), slides);

  const recorded = recordings.recordings.filter(recordingRuns).map(({ tab }) => tab);
  const previewed = targets.find(({ tab }) => tab === hovered?.subject);
  const newTab = changes ? () => session.newTab() : undefined;

  const at = order.findIndex((tab) => tab === selected);
  const reveal = useEffectEvent(() => {
    if (room > 0 && at >= 0 && dragged === undefined) {
      scroll.reveal(places.leftOf(at), places.width);
    }
  });
  useEffect(() => reveal(), [selected, room, targets.length]);

  return (
    <View
      accessibilityRole="tablist"
      style={styles.strip}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      {...scroll.wheel}
    >
      {targets.length === 0 ? (
        <View style={styles.none}>
          <Text size="xs" tone="mutedForeground">
            No tabs
          </Text>
        </View>
      ) : (
        <View style={[styles.seen, { width: Math.min(places.taken, room) }]}>
          <ScrollView
            ref={scroll.view}
            horizontal
            contentContainerStyle={{ width: places.taken }}
            // Android's own scrolling takes a finger that moves before a drag can begin.
            scrollEnabled={!isHeld && dragged === undefined}
            scrollEventThrottle={16}
            showsHorizontalScrollIndicator={false}
            onScroll={({ nativeEvent }) => {
              hide();
              scroll.onScroll(nativeEvent.contentOffset.x);
            }}
          >
            {width === 0
              ? null
              : targets.map((target) => (
                  <BrowserTab
                    key={target.tab}
                    asksForFiles={fileRequests.some(({ tab }) => tab === target.tab)}
                    canReorder={targets.length > 1}
                    isActive={target.tab === selected}
                    isDragged={target.tab === dragged}
                    isRecorded={recorded.includes(target.tab)}
                    last={places.leftOf(targets.length - 1)}
                    left={places.leftOf(order.indexOf(target.tab))}
                    presence={features.presence ? presence : undefined}
                    slides={slides}
                    strip={scroll.strip}
                    target={target}
                    width={places.width}
                    onCarry={(left) => carry(target.tab, places.indexAt(left))}
                    onDrop={(left) => drop(target.tab, places.indexAt(left))}
                    onEnter={(view) => enter(target.tab, view)}
                    onHold={setHeld}
                    onLeave={() => leave(target.tab)}
                    onNatural={(asked) =>
                      setNatural((before) =>
                        before.get(target.tab) === asked
                          ? before
                          : new Map(before).set(target.tab, asked),
                      )
                    }
                    onLift={() => {
                      hide();
                      lift(target.tab);
                    }}
                    onPress={hide}
                  />
                ))}
          </ScrollView>
          {scroll.hides.start ? <Fade color={color} side="left" /> : null}
          {scroll.hides.end ? <Fade color={color} side="right" /> : null}
        </View>
      )}
      <Animated.View style={[styles.new, { transform: [{ translateX: plus }] }]}>
        <IconButton icon="plus" iconSize={12} label="New tab" size={SIZES.small} onPress={newTab} />
      </Animated.View>
      <Floats>
        {TOUCHED ||
        dragged !== undefined ||
        hovered === undefined ||
        previewed === undefined ||
        previewed.tab === selected ? null : (
          <TabPreview anchor={hovered.anchor} target={previewed} />
        )}
      </Floats>
    </View>
  );
}

function useJustChanged(what: string): boolean {
  const before = useRef({ what, at: Number.NEGATIVE_INFINITY });
  if (before.current.what !== what) {
    before.current = { what, at: performance.now() };
  }
  return performance.now() - before.current.at < SLIDES_MS;
}

function useSlidAlong(place: number, slides: boolean): Animated.Value {
  const move = useMove();
  const by = useAnimatedValue(0);
  const before = useRef(place);
  useLayoutEffect(() => {
    const from = before.current - place;
    before.current = place;
    if (from !== 0) {
      by.setValue(slides ? from : 0);
      move(by, 0, { duration: SLIDES_MS, easing: SETTLES, isLaidOut: true });
    }
  }, [by, move, place, slides]);
  return by;
}

function Fade({ color, side }: { readonly color: Color; readonly side: "left" | "right" }) {
  return (
    <View
      // The wheel goes to the strip from here, and a press to the tab below.
      pointerEvents="box-none"
      style={[
        styles.fade,
        { [side]: -1, backgroundImage: `linear-gradient(to ${side}, ${fade(color, 0)}, ${color})` },
      ]}
    />
  );
}

function useStripScroll(room: number, furthest: number) {
  const view = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(0);
  const asked = useRef(0);
  const [hides, setHides] = useState({ start: false, end: false });

  const look = () => {
    const start = scrolled.current > 1;
    const end = scrolled.current < furthest - 1;
    if (hides.start !== start || hides.end !== end) {
      setHides({ start, end });
    }
  };

  const scrollTo = (x: number, animated = false) => {
    const to = Math.min(Math.max(x, 0), furthest);
    scrolled.current = to;
    asked.current = to;
    view.current?.scrollTo({ x: to, animated });
  };
  useEffect(() => {
    // `react-native-gpui` draws no further than the end, but tells places as if it did.
    if (Math.max(scrolled.current, asked.current) > furthest) {
      scrollTo(scrolled.current);
    }
    look();
  }, [furthest]);
  return {
    view,
    hides,
    strip: { room, scrolled, furthest, scrollTo },
    onScroll: (x: number) => {
      scrolled.current = x;
      look();
    },
    reveal: (left: number, width: number) => {
      if (left - FADES < scrolled.current) {
        scrollTo(left - FADES, true);
      } else if (left + width + FADES > scrolled.current + room) {
        scrollTo(left + width + FADES - room, true);
      }
    },
    wheel: {
      onWheel: (event: WheelEvent) => {
        const { x, y } = wheelPixels(event);
        if (!event.nativeEvent.isPinch && Math.abs(y) > Math.abs(x)) {
          scrollTo(scrolled.current + y);
        }
      },
    },
  };
}

const styles = StyleSheet.create({
  strip: { alignItems: "stretch", flex: 1, flexDirection: "row", minWidth: 0 },
  none: { justifyContent: "center", paddingLeft: 8, paddingRight: 4 },
  new: { justifyContent: TOUCHED ? "center" : "flex-end", paddingBottom: TOUCHED ? 0 : 2 },
  seen: { overflow: "hidden" },
  // Past the edge by one: `react-native-gpui` draws the last pixels of a gradient dark.
  fade: { bottom: -1, position: "absolute", top: -1, width: FADES + 1 },
});
