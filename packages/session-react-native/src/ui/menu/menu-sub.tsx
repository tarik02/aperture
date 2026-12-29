import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { Animated, BackHandler, Easing, StyleSheet, useAnimatedValue, View } from "react-native";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../button.tsx";
import { Portal } from "../portal.tsx";
import { type Anchor, useSurface, type ViewRef } from "../surface.tsx";
import { Text } from "../text.tsx";
import { MenuRowFace, type RowLook } from "./item.tsx";
import { type ChosenBy, MenuRootContext, useMenuRoot, useMenuRow } from "./level.ts";
import { MenuPage } from "./menu-sheet.tsx";
import { MenuCard } from "./menu.tsx";

export interface MenuSubProps extends RowLook {
  readonly isOff?: boolean | undefined;
  readonly width?: number | undefined;
  readonly children: ReactNode;
}

export function MenuSub({ isOff = false, width, children, ...look }: MenuSubProps) {
  const root = useMenuRoot();
  const { locate } = useSurface();
  const view = useRef<ViewRef>(null);
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);
  const [chosenBy, setChosenBy] = useState<ChosenBy>("pointer");
  const row = useMenuRow({
    isOff,
    opens: true,
    choose: (by) => {
      setChosenBy(by);
      row.open();
    },
  });
  const { isOpen } = row;

  useEffect(() => {
    if (isOpen) {
      locate(view.current, setAnchor);
    } else {
      setAnchor(undefined);
      setChosenBy("pointer");
    }
  }, [isOpen, locate]);

  return (
    <>
      <MenuRowFace
        {...look}
        ref={view}
        mark="chevronRight"
        row={row}
        state={{ expanded: isOpen }}
        onPress={isOff ? undefined : row.open}
      />
      {root.isSheet ? (
        <SubPage isOpen={isOpen} title={look.title} onBack={row.close}>
          {children}
        </SubPage>
      ) : null}
      {!root.isSheet && anchor !== undefined ? (
        <Portal>
          <MenuRootContext value={root}>
            <MenuCard
              // One pixel lower than the row, as the web's.
              along={-4}
              anchor={anchor}
              beginsAtFirst={chosenBy === "keyboard"}
              gap={0}
              label={look.title}
              placement="right-start"
              width={width}
              onLeave={row.close}
              onPointerEnter={row.keep}
            >
              {children}
            </MenuCard>
          </MenuRootContext>
        </Portal>
      ) : null}
    </>
  );
}

const SLIDES_MS = 260;

interface SubPageProps {
  readonly title: string;
  readonly isOpen: boolean;
  readonly onBack: () => void;
  readonly children: ReactNode;
}

function SubPage(props: SubPageProps) {
  const root = useMenuRoot();
  const [isThere, setThere] = useState(false);
  if (props.isOpen && !isThere) {
    setThere(true);
  }
  return isThere ? (
    <Portal>
      <MenuRootContext value={root}>
        <SubPageView {...props} onGone={() => setThere(false)} />
      </MenuRootContext>
    </Portal>
  ) : null;
}

function SubPageView({
  title,
  isOpen,
  onBack,
  onGone,
  children,
}: SubPageProps & { readonly onGone: () => void }) {
  const { colors } = useTheme();
  const { room } = useSurface();
  const shown = useAnimatedValue(0);
  const gone = useEffectEvent(onGone);
  const back = useEffectEvent(onBack);

  useEffect(() => {
    Animated.timing(shown, {
      toValue: isOpen ? 1 : 0,
      duration: SLIDES_MS,
      easing: Easing.bezier(0.32, 0.72, 0, 1),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !isOpen) {
        gone();
      }
    });
    if (!isOpen) {
      return undefined;
    }
    const listening = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => listening.remove();
  }, [isOpen, shown]);

  return (
    <Animated.View
      pointerEvents={isOpen ? "auto" : "none"}
      style={[
        StyleSheet.absoluteFill,
        {
          backgroundColor: colors.popover,
          transform: [
            { translateX: shown.interpolate({ inputRange: [0, 1], outputRange: [room.width, 0] }) },
          ],
        },
      ]}
    >
      <View style={styles.head}>
        <IconButton
          hidesLabel
          isRound
          icon="chevronLeft"
          iconSize={20}
          label="Back"
          size={44}
          onPress={onBack}
        />
        <Text lines={1} size="base" style={styles.title} weight="500">
          {title}
        </Text>
      </View>
      <MenuPage onLeave={onBack}>{children}</MenuPage>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: "center", flexDirection: "row", height: 52, paddingHorizontal: 8 },
  title: { flex: 1, paddingRight: 44, textAlign: "center" },
});
