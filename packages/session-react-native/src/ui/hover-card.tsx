import type { Placement } from "@floating-ui/core";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { TOUCHED } from "../platform.ts";
import { useFloating } from "./floating.ts";
import { Popup } from "./popup.tsx";
import { Portal } from "./portal.tsx";
import { type Anchor, useSurface, type ViewRef } from "./surface.tsx";

const SHOWS_AFTER_MS = 250;
/** Long enough to reach the next one, which then takes the card over. */
const HIDES_AFTER_MS = 80;

export interface Hovered<Subject> {
  readonly subject: Subject;
  readonly anchor: Anchor;
}

export interface HoverIntent<Subject> {
  readonly hovered: Hovered<Subject> | undefined;
  readonly enter: (subject: Subject, view: ViewRef | null) => void;
  readonly leave: () => void;
  readonly hide: () => void;
}

export function useHoverIntent<Subject>(
  showsAfter = SHOWS_AFTER_MS,
  hidesAfter = HIDES_AFTER_MS,
): HoverIntent<Subject> {
  const { locate } = useSurface();
  const [hovered, setHovered] = useState<Hovered<Subject> | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isShown = hovered !== undefined;

  useEffect(() => () => clearTimeout(timer.current), []);

  return useMemo(() => {
    const after = (wait: number, then: () => void) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(then, wait);
    };
    return {
      hovered,
      enter: (subject, view) =>
        after(isShown ? 0 : showsAfter, () =>
          locate(view, (anchor) => setHovered({ subject, anchor })),
        ),
      leave: () => after(hidesAfter, () => setHovered(undefined)),
      hide: () => {
        clearTimeout(timer.current);
        setHovered(undefined);
      },
    };
  }, [hovered, isShown, locate, showsAfter, hidesAfter]);
}

export interface HoverCardViewProps {
  readonly anchor: Anchor;
  readonly placement?: Placement | undefined;
  readonly gap?: number | undefined;
  readonly margin?: number | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}

export function HoverCardView({
  anchor,
  placement = "bottom-start",
  gap = 8,
  margin = 16,
  style,
  children,
}: HoverCardViewProps) {
  const floating = useFloating({ anchor, placement, gap, margin });
  return (
    <Popup isInert floating={floating} style={style}>
      {children}
    </Popup>
  );
}

export interface HoverCardProps extends Omit<HoverCardViewProps, "anchor" | "children"> {
  readonly content: ReactNode;
  readonly children: ReactNode;
}

export function HoverCard({ content, children, ...card }: HoverCardProps) {
  const view = useRef<ViewRef>(null);
  const { hovered, enter, leave, hide } = useHoverIntent<true>();
  if (TOUCHED) {
    return children;
  }
  return (
    <View
      ref={view}
      collapsable={false}
      onPointerDown={hide}
      onPointerEnter={() => enter(true, view.current)}
      onPointerLeave={leave}
    >
      {children}
      {hovered === undefined ? null : (
        <Portal>
          <HoverCardView {...card} anchor={hovered.anchor}>
            {content}
          </HoverCardView>
        </Portal>
      )}
    </View>
  );
}
