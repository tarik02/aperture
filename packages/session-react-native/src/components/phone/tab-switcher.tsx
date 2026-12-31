import { useInputState, useSession, useSessionSnapshot } from "@aperture-browser/workbench-core";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../../ui/button.tsx";
import { Sheet, SheetScroll } from "../../ui/sheet.tsx";
import { useThumbSide } from "../../ui/side.ts";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useTabOrder } from "../tabs/use-tab-order.ts";
import { cardsIn } from "./cards.ts";
import { TabCard } from "./tab-card.tsx";

export interface TabSwitcherProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function TabSwitcher({ open, onOpenChange }: TabSwitcherProps) {
  const session = useSession();
  const { targets } = useSessionSnapshot();
  const { changes } = useInputState();
  const close = () => onOpenChange(false);
  const newTab = () => {
    session.newTab();
    close();
  };

  return (
    <Sheet
      isTall
      head={
        <View style={styles.head}>
          <Text size="base" weight="500">
            {targets.length === 1 ? "1 tab" : `${targets.length} tabs`}
          </Text>
          <Button
            icon="plus"
            title="New tab"
            variant="secondary"
            onPress={changes ? newTab : undefined}
          />
        </View>
      }
      isOpen={open}
      label="Tabs"
      onClose={close}
    >
      <TabCards
        onSelect={(tab) => {
          session.select(tab);
          close();
        }}
      />
    </Sheet>
  );
}

function TabCards({ onSelect }: { readonly onSelect: (tab: number) => void }) {
  const session = useSession();
  const { edges } = useSurface();
  const isAside = useThumbSide() !== "bottom";
  const { targets, selected } = useSessionSnapshot();
  const { changes } = useInputState();
  const { order, dragged, lift, carry, drop } = useTabOrder();
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [scrolled, setScrolled] = useState(0);
  const places = cardsIn(room.width, targets.length, isAside);

  return (
    <SheetScroll
      contentContainerStyle={{ height: places.taken + edges.bottom + 16 }}
      scrollEventThrottle={64}
      style={styles.cards}
      onLayout={({ nativeEvent: { layout } }) =>
        setRoom({ width: layout.width, height: layout.height })
      }
      onScroll={({ nativeEvent }) => setScrolled(nativeEvent.contentOffset.y)}
    >
      {room.width === 0
        ? null
        : targets.map((target) => {
            const at = order.indexOf(target.tab);
            return (
              <TabCard
                key={target.tab}
                canMove={changes && targets.length > 1}
                isActive={target.tab === selected}
                isDragged={target.tab === dragged}
                isSeen={places.isSeen(at, scrolled, room.height)}
                place={places.placeOf(at)}
                size={places}
                target={target}
                onCarry={(place) => carry(target.tab, places.indexAt(place))}
                onClose={changes ? () => session.closeTab(target.tab) : undefined}
                onDrop={(place) => drop(target.tab, places.indexAt(place))}
                onLift={() => lift(target.tab)}
                onSelect={() => onSelect(target.tab)}
              />
            );
          })}
    </SheetScroll>
  );
}

const styles = StyleSheet.create({
  head: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingBottom: 8,
    paddingLeft: 16,
    paddingRight: 12,
  },
  cards: { flex: 1 },
});
