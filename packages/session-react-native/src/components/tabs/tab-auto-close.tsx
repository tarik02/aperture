import type { Target } from "@aperture-browser/session-client";
import {
  AUTO_CLOSE_PRESETS,
  autoCloseNote,
  spokenTime,
  typedMinutes,
  useAutoCloseLeft,
  useInputState,
  useSession,
  type WorkbenchSlotProps,
} from "@aperture-browser/workbench-core";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Button } from "../../ui/button.tsx";
import { Field } from "../../ui/field.tsx";
import { Icon } from "../../ui/icon.tsx";
import { MenuLabel, MenuRadioGroup, MenuSeparator } from "../../ui/menu/item.tsx";
import { useMenuRoot } from "../../ui/menu/level.ts";
import { MenuSub } from "../../ui/menu/menu-sub.tsx";
import { Pulse } from "../../ui/pulse.tsx";
import { Text } from "../../ui/text.tsx";

export function TabAutoCloseBadge({ target }: { readonly target: Target }) {
  const { colors } = useTheme();
  const time = useAutoCloseLeft(target);
  if (time === undefined) {
    return null;
  }
  const color = time.soon ? colors.destructive : colors.mutedForeground;
  return (
    <Pulse
      isOn={time.soon}
      style={[
        styles.badge,
        time.soon ? { backgroundColor: fade(colors.destructive, 0.1) } : undefined,
      ]}
    >
      <Icon name="timer" color={color} size={12} />
      <Text color={color} size="tiny" style={styles.left} weight={time.soon ? "500" : "400"}>
        {time.left}
      </Text>
    </Pulse>
  );
}

export function TabAutoCloseNote({ target: { autoClose } }: { readonly target: Target }) {
  const { colors } = useTheme();
  if (autoClose === undefined) {
    return null;
  }
  return (
    <View style={styles.note}>
      <Icon name="timer" color={colors.mutedForeground} size={12} />
      <Text size="xs" style={styles.noted} tone="mutedForeground">
        {autoCloseNote(autoClose)}
      </Text>
    </View>
  );
}

const CHOICES = [
  ...AUTO_CLOSE_PRESETS.map((seconds) => ({ value: seconds, title: spokenTime(seconds) })),
  { value: undefined, title: "Never" },
];

export function TabAutoCloseItem({ target }: WorkbenchSlotProps) {
  const session = useSession();
  const { changes } = useInputState();
  if (target === undefined) {
    return null;
  }
  const after = target.autoClose?.after;
  return (
    <MenuSub
      icon={after === undefined ? "timerOff" : "timer"}
      isOff={!changes}
      title="Auto close after inactivity"
      value={after === undefined ? "Never" : spokenTime(after)}
      width={224}
    >
      <MenuRadioGroup
        closes
        choices={CHOICES}
        label="How long the tab may sit unused"
        value={after}
        onChoose={(seconds) => session.setAutoClose(target.tab, seconds)}
      />
      <MenuSeparator />
      <CustomTime
        key={after}
        after={after}
        onApply={(seconds) => session.setAutoClose(target.tab, seconds)}
      />
    </MenuSub>
  );
}

function CustomTime({
  after,
  onApply,
}: {
  readonly after: number | undefined;
  readonly onApply: (seconds: number) => void;
}) {
  const { close } = useMenuRoot();
  const [minutes, setMinutes] = useState(
    after === undefined || after % 60 !== 0 ? "" : String(after / 60),
  );
  const seconds = typedMinutes(minutes);
  const apply =
    seconds === undefined || seconds === after
      ? undefined
      : () => {
          onApply(seconds);
          close();
        };
  return (
    <View style={styles.custom}>
      <MenuLabel title="Custom" />
      <View style={styles.typed}>
        <Field
          inputMode="numeric"
          label="Minutes"
          value={minutes}
          onChange={(typed) => setMinutes(typed.replaceAll(/\D/gu, ""))}
          onEscape={close}
          onSubmit={apply}
        />
        <Text size="xs" tone="mutedForeground">
          minutes
        </Text>
      </View>
      <View style={styles.apply}>
        <Button title="Apply" onPress={apply} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: "center",
    borderRadius: 5,
    flexDirection: "row",
    gap: 2,
    paddingHorizontal: 2,
  },
  left: { fontVariant: ["tabular-nums"] },
  note: { alignItems: "center", flexDirection: "row", gap: 4 },
  noted: { flexShrink: 1 },
  custom: { paddingBottom: 6 },
  typed: { alignItems: "center", flexDirection: "row", gap: 8, paddingHorizontal: 6 },
  apply: { paddingHorizontal: 6, paddingTop: 8 },
});
