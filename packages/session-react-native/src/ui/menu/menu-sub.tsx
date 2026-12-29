import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { Animated, Easing, StyleSheet, useAnimatedValue, View } from "react-native";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../button.tsx";
import { Floats } from "../floats.tsx";
import { Portal } from "../portal.tsx";
import { type Anchor, useSurface } from "../surface.tsx";
import { Text } from "../text.tsx";
import { useBackButton } from "../use-back-button.ts";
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
  const { isOpen, view } = row;

  useLayoutEffect(() => {
    setAnchor(isOpen ? locate(view.current) : undefined);
    if (!isOpen) {
      setChosenBy("pointer");
    }
  }, [isOpen, locate, view]);

  return (
    <>
      <MenuRowFace
        {...look}
        mark="chevronRight"
        row={row}
        state={{ expanded: isOpen }}
        onPress={isOff ? undefined : row.open}
      />
      {root.isSheet ? (
        <SubPage isOpen={isOpen} title={look.title} onBack={row.close}>
          {children}
        </SubPage>
      ) : (
        <Floats>
          {anchor === undefined ? null : (
            <MenuRootContext value={root}>
              <MenuCard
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
          )}
        </Floats>
      )}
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
  }, [isOpen, shown]);

  useBackButton(onBack, isOpen);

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
