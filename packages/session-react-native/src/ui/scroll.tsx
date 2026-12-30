import { type ComponentRef, useRef } from "react";
import { ScrollView, type ScrollViewProps } from "react-native";
import { TOUCHED } from "../platform.ts";

/** Goes back to its end once that is nearer: `react-native-gpui` only draws it so, and tells other places. */
export function Scroll({ onContentSizeChange, onLayout, onScroll, ...view }: ScrollViewProps) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(0);
  const room = useRef(0);
  const length = useRef(0);

  const stayWithin = () => {
    const furthest = Math.max(length.current - room.current, 0);
    if (!TOUCHED && scrolled.current > furthest) {
      scrolled.current = furthest;
      scroll.current?.scrollTo({ y: furthest, animated: false });
    }
  };
  return (
    <ScrollView
      scrollEventThrottle={16}
      {...view}
      ref={scroll}
      onContentSizeChange={(width, height) => {
        length.current = height;
        stayWithin();
        onContentSizeChange?.(width, height);
      }}
      onLayout={(event) => {
        room.current = event.nativeEvent.layout.height;
        stayWithin();
        onLayout?.(event);
      }}
      onScroll={(event) => {
        scrolled.current = event.nativeEvent.contentOffset.y;
        onScroll?.(event);
      }}
    />
  );
}
