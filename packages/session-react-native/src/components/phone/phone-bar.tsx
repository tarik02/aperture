import { hostOf, type Presence } from "@aperture-browser/session-client";
import {
  holdsTab,
  useAddress,
  useInputState,
  useSession,
  useSessionSnapshot,
  useWatchedTarget,
  WorkbenchSlot,
} from "@aperture-browser/workbench-core";
import { StyleSheet, TextInput, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../../ui/button.tsx";
import { MenuButton } from "../../ui/menu/menu-button.tsx";
import { Press } from "../../ui/press.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { WorkbenchMenuSlot } from "../../workbench/menu-slot.tsx";
import { MemberAvatar } from "../members.tsx";
import { CompactContext } from "../toolbar.tsx";
import { PhoneQuickItems } from "./phone-menu.tsx";

export const BAR_HEIGHT = 56;
const PRESSED = 44;

export interface PhoneBarProps {
  readonly isEditing: boolean;
  readonly onEdit: (isEditing: boolean) => void;
  readonly onTabs: () => void;
  readonly onPeople: () => void;
}

export function PhoneBar({ isEditing, onEdit, onTabs, onPeople }: PhoneBarProps) {
  const session = useSession();
  const { colors } = useTheme();
  const { edges } = useSurface();
  const { features } = useWorkbench();
  const { changes } = useInputState();
  const watched = useWatchedTarget();
  const { targets, presence } = useSessionSnapshot();

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: colors.popover,
          borderTopColor: colors.border,
          height: BAR_HEIGHT + edges.bottom,
          paddingBottom: edges.bottom,
          paddingLeft: 8 + edges.left,
          paddingRight: 8 + edges.right,
        },
      ]}
    >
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
              iconSize={20}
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
            <AddressButton onEdit={() => onEdit(true)} />
          ) : (
            <View style={styles.rest} />
          )}
          {features.presence && presence !== undefined ? (
            <PeopleButton presence={presence} onPress={onPeople} />
          ) : null}
          <WorkbenchSlot name="toolbar.end" />
          {features.tabs ? <TabsButton count={targets.length} onPress={onTabs} /> : null}
          {features.menus ? (
            <MenuButton
              isRound
              foot={<PhoneQuickItems />}
              icon="moreHorizontal"
              iconSize={20}
              label="Menu"
              size={PRESSED}
            >
              <CompactContext value>
                <WorkbenchMenuSlot name="menu.phone" />
              </CompactContext>
            </MenuButton>
          ) : null}
        </>
      )}
    </View>
  );
}

function AddressButton({ onEdit }: { readonly onEdit: () => void }) {
  const { colors } = useTheme();
  const address = useAddress();
  const place = address.value === "" ? "" : hostOf(address.value);
  return (
    <Press
      label={place === "" ? "Address" : `Address: ${place}`}
      style={({ isPressed }) => [
        styles.address,
        { backgroundColor: fade(colors.foreground, isPressed ? 0.12 : 0.06) },
      ]}
      onPress={address.navigates ? onEdit : undefined}
    >
      <Text lines={1} size="row" tone={place === "" ? "mutedForeground" : "foreground"}>
        {place === "" ? "Search or type an address" : place}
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
  onPress,
}: {
  readonly presence: Presence;
  readonly onPress: () => void;
}) {
  const others = presence.members.filter((member) => member.id !== presence.you);
  const shown = others.find((member) => holdsTab(presence, member)) ?? others[0];
  if (shown === undefined) {
    return null;
  }
  return (
    <Press
      label={`${others.length + 1} people in the session`}
      style={() => styles.people}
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
  bar: { alignItems: "center", borderTopWidth: 1, flexDirection: "row", gap: 4 },
  rest: { flex: 1 },
  address: {
    borderRadius: 20,
    flex: 1,
    height: 40,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  typed: {
    fontSize: 16,
    includeFontPadding: false,
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingVertical: 0,
  },
  people: {
    borderRadius: PRESSED / 2,
    gap: 4,
    height: PRESSED,
    justifyContent: "center",
    minWidth: PRESSED,
  },
  count: {
    alignItems: "center",
    borderRadius: 6,
    borderWidth: 1.75,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  number: { fontSize: 11, fontVariant: ["tabular-nums"], lineHeight: 14 },
});
