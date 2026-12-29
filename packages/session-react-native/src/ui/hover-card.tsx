import type { Placement } from "@floating-ui/core";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { TOUCHED } from "../platform.ts";
import { useOver } from "../over.ts";
import { useFloating } from "./floating.ts";
import { Floats } from "./floats.tsx";
import { Popup } from "./popup.tsx";
import { type Anchor, useSurface, type ViewRef } from "./surface.tsx";

const SHOWS_AFTER_MS = 250;
// The next one is entered before this one is told to be left.
const HIDES_AFTER_MS = 40;

export interface Hovered<Subject> {
  readonly subject: Subject;
  readonly anchor: Anchor;
}

export interface HoverIntent<Subject> {
  readonly hovered: Hovered<Subject> | undefined;
  readonly enter: (subject: Subject, view: ViewRef | null) => void;
  readonly leave: (subject: Subject) => void;
  readonly hide: () => void;
}

export function useHoverIntent<Subject>(
  showsAfter = SHOWS_AFTER_MS,
  hidesAfter = HIDES_AFTER_MS,
): HoverIntent<Subject> {
  const { locate } = useSurface();
  const [hovered, setHovered] = useState<Hovered<Subject> | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const entered = useRef<Subject>(undefined);
  const isShown = hovered !== undefined;

  useEffect(() => () => clearTimeout(timer.current), []);

  return useMemo(() => {
    const after = (wait: number, then: () => void) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(then, wait);
    };
    return {
      hovered,
      enter: (subject, view) => {
        entered.current = subject;
        after(isShown ? 0 : showsAfter, () => {
          const anchor = locate(view);
          setHovered(anchor && { subject, anchor });
        });
      },
      leave: (subject) => {
        if (entered.current === subject) {
          after(hidesAfter, () => setHovered(undefined));
        }
      },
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
  const over = useOver((isOver) => (isOver ? enter(true, view.current) : leave(true)));
  if (TOUCHED) {
    return children;
  }
  return (
    <View
      ref={view}
      collapsable={false}
      onPointerDown={hide}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
    >
      {children}
      <Floats>
        {hovered === undefined ? null : (
          <HoverCardView {...card} anchor={hovered.anchor}>
            {content}
          </HoverCardView>
        )}
      </Floats>
    </View>
  );
}
