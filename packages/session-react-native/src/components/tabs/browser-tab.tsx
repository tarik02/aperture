import type { Presence, Target } from "@aperture-browser/session-client";
import {
  tabLabel,
  useInputState,
  useSession,
  WorkbenchSlot,
} from "@aperture-browser/workbench-core";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { useOver } from "../../over.ts";
import { TOUCHED } from "../../platform.ts";
import { fade } from "../../theme/color.ts";
import { SIZES } from "../../theme/sizes.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Fill } from "../../ui/fill.tsx";
import { asksForMenu } from "../../ui/menu/context-menu.tsx";
import { Menu, useMenu } from "../../ui/menu/menu.tsx";
import { Press } from "../../ui/press.tsx";
import { Pulse } from "../../ui/pulse.tsx";
import type { ViewRef } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { WorkbenchMenuSlot } from "../../workbench/menu-slot.tsx";
import { ASKS, TabAsides } from "./tab-asides.tsx";
import { TabAutoCloseBadge } from "./tab-auto-close.tsx";
import { TabFavicon } from "./tab-favicon.tsx";
import { type TabDragOptions, useTabDrag } from "./use-tab-drag.ts";

const MIDDLE = 1;

const widthOf = ({ current }: RefObject<ViewRef | null>) =>
  current?.getBoundingClientRect().width ?? 0;

export interface BrowserTabProps extends Omit<TabDragOptions, "canDrag"> {
  readonly target: Target;
  readonly isActive: boolean;
  readonly canReorder: boolean;
  readonly isRecorded: boolean;
  readonly asksForFiles: boolean;
  readonly presence: Presence | undefined;
  readonly onEnter: (view: ViewRef | null) => void;
  readonly onLeave: () => void;
  readonly onHold: (isHeld: boolean) => void;
  readonly onNatural: (width: number) => void;
  readonly onPress: () => void;
}

/** Its name and its buttons are beside each other: within a button they are hidden from screen readers. */
export function BrowserTab({
  target,
  isActive,
  canReorder,
  isRecorded,
  asksForFiles,
  presence,
  onEnter,
  onLeave,
  onHold,
  onNatural,
  onPress,
  ...place
}: BrowserTabProps) {
  const session = useSession();
  const { colors, radii } = useTheme();
  const { targetFaviconUrl } = useWorkbench();
  const { open, changes } = useInputState();
  const view = useRef<ViewRef>(null);
  const room = useRef<ViewRef>(null);
  const written = useRef<ViewRef>(null);
  const menu = useMenu();
  const [isHovered, setHovered] = useState(false);
  const over = useOver((isOver) => {
    setHovered(isOver);
    if (isOver) {
      onEnter(view.current);
    } else {
      onLeave();
    }
  });
  useLayoutEffect(() => onNatural(widthOf(view) - widthOf(room) + widthOf(written)));
  const { x, panHandlers, hold } = useTabDrag({
    ...place,
    canDrag: open && changes && canReorder,
    onLift: () => {
      menu.close();
      place.onLift();
    },
  });
  const { isDragged } = place;
  const isRaised = isActive || isDragged;
  const title = tabLabel(target);
  const tone = isActive ? colors.foreground : colors.mutedForeground;
  const corners = { borderTopLeftRadius: radii.lg - 1, borderTopRightRadius: radii.lg - 1 };
  const wasPressed = useRef(false);
  const select = () => {
    onPress();
    session.select(target.tab);
  };

  return (
    <Animated.View
      ref={view}
      collapsable={false}
      style={[
        styles.tab,
        {
          backgroundColor: isRaised ? colors.background : undefined,
          borderColor: isRaised ? colors.border : "transparent",
          borderTopLeftRadius: radii.lg,
          borderTopRightRadius: radii.lg,
          transform: [{ translateX: x }],
          width: place.width,
        },
        isDragged ? styles.dragged : undefined,
      ]}
      {...panHandlers}
      onPointerDown={(event) => {
        if (asksForMenu(event)) {
          onPress();
          menu.openAtPointer(event);
        } else if (!TOUCHED && event.nativeEvent.button === 0 && open && !isActive) {
          wasPressed.current = true;
          select();
        }
      }}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
      onPointerUp={({ nativeEvent }) => {
        if (nativeEvent.button === MIDDLE && isHovered && changes) {
          session.closeTab(target.tab);
        }
      }}
    >
      {isRaised ? null : (
        <Fill
          isLit={isHovered}
          lit={colors.muted}
          rest={fade(colors.muted, 0.55)}
          style={corners}
        />
      )}
      <Press
        keepsKeyboard
        label={title}
        role="tab"
        state={{ selected: isActive }}
        style={() => styles.name}
        onLongPress={() => {
          hold();
          onHold(true);
          menu.openAt(view.current);
        }}
        onPress={
          open
            ? () => {
                if (!wasPressed.current) {
                  select();
                }
                wasPressed.current = false;
              }
            : undefined
        }
        onPressOut={() => onHold(false)}
      >
        <TabFavicon src={targetFaviconUrl(target)} />
        {isRecorded ? (
          <Pulse style={[styles.mark, { backgroundColor: colors.destructive }]} />
        ) : null}
        {asksForFiles ? <Icon name="paperclip" color={ASKS} size={14} /> : null}
        <View ref={room} collapsable={false} style={styles.title}>
          <Text color={tone} isOff={!open} lines={1} size="xs">
            {title}
          </Text>
          <View aria-hidden style={styles.ruler}>
            <View style={styles.line}>
              <View ref={written} collapsable={false}>
                <Text lines={1} size="xs">
                  {title}
                </Text>
              </View>
            </View>
          </View>
        </View>
        <WorkbenchSlot name="tab.marks" target={target} />
        <TabAutoCloseBadge target={target} />
      </Press>
      <TabAsides isHovered={isHovered} presence={presence} target={target} tone={tone} />
      <Menu
        anchor={menu.anchor}
        gap={0}
        label={`Tab: ${title}`}
        placement={TOUCHED ? "bottom-start" : "right-start"}
        onClose={menu.close}
      >
        <WorkbenchMenuSlot name="menu.tab" target={target} />
      </Menu>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  tab: {
    alignItems: "center",
    borderBottomWidth: 0,
    borderWidth: 1,
    bottom: 0,
    flexDirection: "row",
    gap: 6,
    height: SIZES.tab,
    left: 0,
    paddingHorizontal: 7,
    position: "absolute",
  },
  dragged: { boxShadow: "0 4px 6px rgba(0, 0, 0, 0.1)", zIndex: 1 },
  name: { alignSelf: "stretch", flex: 1, gap: 6, minWidth: 0 },
  title: { flex: 1, minWidth: 0 },
  ruler: { height: 0, left: 0, overflow: "hidden", position: "absolute", right: 0 },
  line: { flexDirection: "row", width: 416 },
  mark: { borderRadius: 4, height: 8, width: 8 },
});
