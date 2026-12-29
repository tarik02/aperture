import type { Size } from "@aperture-browser/session-client";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type LayoutChangeEvent,
  type StyleProp,
  StyleSheet,
  View,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { type Color } from "../theme/color.ts";
import { PortalContext, PortalHost, usePortalStore } from "./portal.tsx";

export type ViewRef = ComponentRef<typeof View>;

export interface Anchor extends Size {
  readonly x: number;
  readonly y: number;
}

export interface Edges {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const NO_EDGES: Edges = { top: 0, right: 0, bottom: 0, left: 0 };

export interface Surface {
  readonly room: Size;
  readonly edges: Edges;
  readonly locate: (view: ViewRef | null, found: (anchor: Anchor) => void) => void;
  readonly locatePoint: (x: number, y: number, found: (anchor: Anchor) => void) => void;
  readonly giveKeyboardBack: () => void;
}

const SurfaceContext = createContext<Surface | null>(null);

export function useSurface(): Surface {
  const surface = use(SurfaceContext);
  if (surface === null) {
    throw new Error("The workbench's parts are used outside a SessionWorkbench");
  }
  return surface;
}

export interface SurfaceViewProps extends Pick<ViewProps, "onKeyDownCapture"> {
  readonly ref?: RefObject<ViewRef | null> | undefined;
  readonly edges?: Edges | undefined;
  readonly color: Color;
  readonly style?: StyleProp<ViewStyle>;
  readonly onLayout?: ((event: LayoutChangeEvent) => void) | undefined;
  readonly giveKeyboardBack: () => void;
  readonly children: ReactNode;
}

const NOWHERE: Size = { width: 0, height: 0 };

export function SurfaceView({
  ref,
  edges = NO_EDGES,
  color,
  style,
  onLayout,
  giveKeyboardBack,
  children,
  ...keys
}: SurfaceViewProps) {
  const own = useRef<ViewRef>(null);
  const view = ref ?? own;
  const portal = usePortalStore();
  const [room, setRoom] = useState(NOWHERE);

  const surface = useMemo<Surface>(
    () => ({
      room,
      edges,
      giveKeyboardBack,
      // By the window, which tells where a view is seen: its place in the layout leaves out
      // what it was moved by.
      locate: (located, found) =>
        view.current?.measureInWindow((left, top) =>
          located?.measureInWindow((x, y, width, height) =>
            found({ x: x - left, y: y - top, width, height }),
          ),
        ),
      locatePoint: (x, y, found) =>
        view.current?.measureInWindow((left, top) =>
          found({ x: x - left, y: y - top, width: 0, height: 0 }),
        ),
    }),
    [room, edges, giveKeyboardBack, view],
  );

  return (
    <SurfaceContext value={surface}>
      <PortalContext value={portal}>
        <View
          ref={view}
          collapsable={false}
          style={[styles.surface, { backgroundColor: color }, style]}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            setRoom({ width, height });
            onLayout?.(event);
          }}
          {...keys}
        >
          {children}
          <PortalHost portal={portal} />
        </View>
      </PortalContext>
    </SurfaceContext>
  );
}

const styles = StyleSheet.create({
  surface: { flex: 1, overflow: "hidden" },
});
