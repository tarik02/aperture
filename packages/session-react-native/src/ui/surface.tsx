import type { Size } from "@aperture-browser/session-client";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useCallback,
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
import { KeyboardContext } from "./keyboard.ts";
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
  readonly covered: number;
  readonly locate: (view: ViewRef | null) => Anchor | undefined;
  readonly locatePoint: (x: number, y: number) => Anchor;
  readonly closeByEscape: (close: () => void) => () => void;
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
  readonly covered?: number | undefined;
  readonly color: Color;
  readonly style?: StyleProp<ViewStyle>;
  readonly onLayout?: ((event: LayoutChangeEvent) => void) | undefined;
  readonly giveKeyboardBack: () => void;
  /** Over all that opens. */
  readonly above?: ReactNode;
  readonly children: ReactNode;
}

const NOWHERE: Size = { width: 0, height: 0 };

export function SurfaceView({
  ref,
  edges = NO_EDGES,
  covered = 0,
  color,
  style,
  onLayout,
  giveKeyboardBack,
  onKeyDownCapture,
  above,
  children,
}: SurfaceViewProps) {
  const own = useRef<ViewRef>(null);
  const view = ref ?? own;
  const portal = usePortalStore();
  const [room, setRoom] = useState(NOWHERE);

  const locatePoint = useCallback(
    (x: number, y: number) => {
      const { x: left = 0, y: top = 0 } = view.current?.getBoundingClientRect() ?? {};
      return { x: x - left, y: y - top, width: 0, height: 0 };
    },
    [view],
  );

  const closers = useRef<readonly (() => void)[]>([]);
  const closeByEscape = useCallback((close: () => void) => {
    closers.current = [...closers.current, close];
    return () => {
      closers.current = closers.current.filter((one) => one !== close);
    };
  }, []);

  const surface = useMemo<Surface>(
    () => ({
      room,
      edges,
      covered,
      closeByEscape,
      locate: (located) => {
        const box = located?.getBoundingClientRect();
        return box && { ...locatePoint(box.x, box.y), width: box.width, height: box.height };
      },
      locatePoint,
    }),
    [room, edges, covered, closeByEscape, locatePoint],
  );

  return (
    <SurfaceContext value={surface}>
      <PortalContext value={portal}>
        <KeyboardContext value={giveKeyboardBack}>
          <View
            ref={view}
            collapsable={false}
            style={[styles.surface, { backgroundColor: color }, style]}
            onLayout={(event) => {
              const { width, height } = event.nativeEvent.layout;
              setRoom({ width, height });
              onLayout?.(event);
            }}
            onKeyDownCapture={
              onKeyDownCapture &&
              ((event) => {
                const close = closers.current.at(-1);
                if (event.nativeEvent.key === "Escape" && close !== undefined) {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                  return;
                }
                onKeyDownCapture(event);
              })
            }
          >
            {children}
            <PortalHost portal={portal} />
            {above}
          </View>
        </KeyboardContext>
      </PortalContext>
    </SurfaceContext>
  );
}

const styles = StyleSheet.create({
  surface: { flex: 1, overflow: "hidden" },
});
