import { hostOf, type Presence } from "@aperture-browser/session-client";
import {
  holdsTab,
  recordingRuns,
  useAddress,
  useInputState,
  useSession,
  useSessionSnapshot,
  useWatchedTarget,
  WorkbenchSlot,
} from "@aperture-browser/workbench-core";
import { use } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { type Color, fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../../ui/button.tsx";
import { MenuButton } from "../../ui/menu/menu-button.tsx";
import { Press } from "../../ui/press.tsx";
import { Pulse } from "../../ui/pulse.tsx";
import type { Side } from "../../ui/side.ts";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { WorkbenchMenuSlot } from "../../workbench/menu-slot.tsx";
import { MemberAvatar } from "../members.tsx";
import { CompactContext } from "../toolbar.tsx";
import { Comes, Glass } from "./glass.tsx";
import { PhoneContext } from "./phone-context.ts";
import { PhoneQuickItems } from "./phone-menu.tsx";
import { useSwipe } from "./swipe.ts";

const PRESSED = 40;
const PILL = 48;
const GAP = 6;
const SWIPED_AFTER = 20;

export const BAR_ROOM = PILL + 3 * GAP;

export interface PhoneBarProps {
  readonly side: Side;
  readonly stands: boolean;
  readonly isAway: boolean;
  readonly isEditing: boolean;
  readonly onAway: () => void;
  readonly onEdit: (isEditing: boolean) => void;
  readonly onTabs: () => void;
  readonly onPeople: () => void;
}

export function PhoneBar({
  side,
  stands,
  isAway,
  isEditing,
  onAway,
  onEdit,
  onTabs,
  onPeople,
}: PhoneBarProps) {
  const session = useSession();
  const { edges, covered } = useSurface();
  const { features, drawing, setDrawing } = useWorkbench();
  const { changes } = useInputState();
  const watched = useWatchedTarget();
  const phone = use(PhoneContext);
  const { targets, presence, connection } = useSessionSnapshot();
  const isRail = side !== "bottom" && !isEditing;
  const swipe = useSwipe(
    side,
    (isInward) => {
      if (isEditing) {
        return;
      }
      if (isInward && features.tabs) {
        onTabs();
      } else if (!isInward && !stands) {
        onAway();
      }
    },
    SWIPED_AFTER,
  );
  const across = { left: edges.left + 8, right: edges.right + 8 };
  const people =
    features.presence && presence !== undefined && connection.state === "open" ? (
      <PeopleButton isRail={isRail} presence={presence} onPress={onPeople} />
    ) : null;

  return (
    <Comes
      from={PILL + GAP}
      isThere={!isAway}
      side={isRail ? side : "bottom"}
      style={
        side === "bottom"
          ? { ...across, bottom: Math.max(GAP, edges.bottom, covered + GAP) }
          : isEditing
            ? { ...across, top: edges.top + GAP }
            : {
                bottom: edges.bottom,
                justifyContent: "center",
                top: edges.top,
                [side]: stands ? (edges[side] - PILL) / 2 : edges[side] + 4,
              }
      }
    >
      <View style={isRail ? undefined : styles.across}>
        <Glass handlers={swipe} style={isRail ? styles.rail : styles.pill}>
          {isEditing ? (
            <PhoneAddress onDone={() => onEdit(false)} />
          ) : (
            <>
              <WorkbenchSlot name="toolbar.start" />
              {features.navigation ? (
                <IconButton
                  hidesLabel
                  isRound
                  icon="arrowLeft"
                  label="Back"
                  size={PRESSED}
                  onPress={
                    changes && watched?.goesBack === true
                      ? () => session.go({ along: "back" })
                      : undefined
                  }
                />
              ) : null}
              {features.addressBar ? (
                <AddressButton isRail={isRail} onEdit={() => onEdit(true)} />
              ) : isRail ? null : (
                <View style={styles.rest} />
              )}
              {drawing ? (
                <IconButton
                  hidesLabel
                  isRound
                  icon="pencil"
                  label="Stop drawing"
                  size={PRESSED}
                  state={{ selected: true }}
                  variant="secondary"
                  onPress={() => setDrawing(false)}
                />
              ) : null}
              {isRail ? null : people}
              <WorkbenchSlot name="toolbar.end" />
              {features.tabs ? <TabsButton count={targets.length} onPress={onTabs} /> : null}
              {features.menus ? (
                <View>
                  <MenuButton
                    isRound
                    foot={<PhoneQuickItems />}
                    icon="moreHorizontal"
                    label="Menu"
                    size={PRESSED}
                    onOpenChange={phone.onMenu}
                  >
                    <PhoneContext value={phone}>
                      <CompactContext value>
                        <WorkbenchMenuSlot name="menu.phone" />
                      </CompactContext>
                    </PhoneContext>
                  </MenuButton>
                  <MenuDot />
                </View>
              ) : null}
            </>
          )}
        </Glass>
        {/* Below the rail and not in it: its buttons stay where they are as people come and go. */}
        {isRail && people !== null ? <View style={styles.below}>{people}</View> : null}
      </View>
    </Comes>
  );
}

const ASKS: Color = "#fe9a00";

function MenuDot() {
  const { colors } = useTheme();
  const { recordings } = useWorkbench();
  const asks = useSessionSnapshot().fileRequests.length > 0;
  if (!asks && !recordings.recordings.some(recordingRuns)) {
    return null;
  }
  return (
    <View pointerEvents="none" style={styles.dotPlace}>
      <Pulse
        isOn={asks}
        style={[
          styles.dot,
          {
            backgroundColor: asks ? ASKS : colors.destructive,
            boxShadow: `0 0 0 2px ${colors.background}`,
          },
        ]}
      />
    </View>
  );
}

function AddressButton({
  isRail,
  onEdit,
}: {
  readonly isRail: boolean;
  readonly onEdit: () => void;
}) {
  const { colors } = useTheme();
  const address = useAddress();
  const isConnecting = useSessionSnapshot().connection.state === "connecting";
  const place = address.value === "" ? "" : hostOf(address.value);
  const act = address.navigates ? onEdit : undefined;
  if (isRail) {
    return (
      <IconButton
        hidesLabel
        isRound
        icon="search"
        label={`Address: ${place}`}
        size={PRESSED}
        onPress={act}
      />
    );
  }
  return (
    <Press
      label={place === "" ? "Address" : `Address: ${place}`}
      style={({ isPressed }) => [
        styles.address,
        { backgroundColor: fade(colors.foreground, isPressed ? 0.12 : 0.06) },
      ]}
      onPress={act}
    >
      <Text isOff={act === undefined} lines={1}>
        {isConnecting ? "Connecting…" : place === "" ? "Search or type an address" : place}
      </Text>
    </Press>
  );
}

function PhoneAddress({ onDone }: { readonly onDone: () => void }) {
  const { colors, fonts } = useTheme();
  const address = useAddress();
  return (
    <>
      <TextInput
        autoFocus
        disableFullscreenUI
        selectTextOnFocus
        accessibilityLabel="Address"
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        inputMode="url"
        placeholder="Search or type an address"
        placeholderTextColor={colors.mutedForeground}
        returnKeyType="go"
        style={[
          styles.address,
          styles.typed,
          {
            backgroundColor: fade(colors.foreground, 0.06),
            color: colors.foreground,
            fontFamily: fonts.sans,
          },
        ]}
        value={address.value}
        onBlur={() => {
          address.reset();
          onDone();
        }}
        onChangeText={address.type}
        onSubmitEditing={({ nativeEvent }) => address.submit(nativeEvent.text)}
      />
      <IconButton
        hidesLabel
        isRound
        icon="close"
        iconSize={20}
        label="Cancel"
        size={PRESSED}
        onPress={onDone}
      />
    </>
  );
}

function PeopleButton({
  presence,
  isRail,
  onPress,
}: {
  readonly isRail: boolean;
  readonly presence: Presence;
  readonly onPress: () => void;
}) {
  const others = presence.members.filter((member) => member.id !== presence.you);
  const shown = others.find((member) => holdsTab(presence, member)) ?? others[0];
  if (shown === undefined) {
    return null;
  }
  const button = (
    <Press
      label={`${others.length + 1} people in the session`}
      style={() => (isRail ? styles.peopleBelow : styles.people)}
      onPress={onPress}
    >
      <MemberAvatar holds={holdsTab(presence, shown)} member={shown} />
      {others.length > 1 ? (
        <Text size="xs" tone="mutedForeground" weight="500">
          +{others.length - 1}
        </Text>
      ) : null}
    </Press>
  );
  return isRail ? <Glass>{button}</Glass> : button;
}

function TabsButton({ count, onPress }: { readonly count: number; readonly onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <IconButton hidesLabel isRound label={`Tabs: ${count}`} size={PRESSED} onPress={onPress}>
      <View style={[styles.count, { borderColor: colors.foreground }]}>
        <Text size="xs" style={styles.number} weight="600">
          {count > 99 ? ":)" : count}
        </Text>
      </View>
    </IconButton>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: "row", gap: 2, height: PILL, paddingHorizontal: 4, width: "100%" },
  rail: { gap: 2, paddingVertical: 4, width: PILL },
  across: { width: "100%" },
  below: { marginTop: 4, position: "absolute", top: "100%" },
  dotPlace: { position: "absolute", right: 6, top: 6 },
  dot: { borderRadius: 4, height: 8, width: 8 },
  rest: { flex: 1 },
  address: {
    borderRadius: 20,
    flex: 1,
    height: 40,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  typed: {
    fontSize: 16,
    includeFontPadding: false,
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: 16,
    paddingVertical: 0,
  },
  people: {
    borderRadius: PRESSED / 2,
    gap: 4,
    height: PRESSED,
    justifyContent: "center",
    minWidth: PRESSED,
  },
  peopleBelow: {
    flexDirection: "column",
    gap: 2,
    justifyContent: "center",
    minHeight: PILL,
    paddingVertical: 4,
    width: PILL,
  },
  count: {
    alignItems: "center",
    borderRadius: 6,
    borderWidth: 1.5,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  number: { fontSize: 11, fontVariant: ["tabular-nums"], lineHeight: 14 },
});
