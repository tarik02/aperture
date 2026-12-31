import type { Pace } from "@aperture-browser/session-client";
import {
  CAPTURES,
  choiceLabel,
  EDIT_RATES,
  type EditSettings,
  formatDuration,
  IDLES,
  PACES,
  useRecordingActs,
  useRecordingSettings,
  useSessionSnapshot,
  useSetPace,
} from "@aperture-browser/workbench-core";
import { useNow } from "@aperture-browser/ui/hooks/use-now";
import { Fragment } from "react";
import { StyleSheet } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import {
  MenuCheckboxItem,
  type MenuChoice,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
} from "../ui/menu/item.tsx";
import { MenuSub } from "../ui/menu/menu-sub.tsx";
import { Pulse } from "../ui/pulse.tsx";
import { Text } from "../ui/text.tsx";
import { useWorkbench } from "../workbench/context.tsx";

const NOT_YOURS = "Not yours to make here";

export function RecordItem() {
  const { allowed, record } = useRecordingActs();
  return (
    <MenuItem
      detail={allowed ? undefined : NOT_YOURS}
      icon="circle"
      title="Record this tab"
      onPress={record}
    />
  );
}

export function ScreenshotItem() {
  const { allowed, takeScreenshot } = useRecordingActs();
  return (
    <MenuItem
      stays
      detail={allowed ? undefined : NOT_YOURS}
      icon="camera"
      title="Screenshot"
      onPress={takeScreenshot}
    />
  );
}

export function RunningRecordingItems() {
  const { colors } = useTheme();
  const { running } = useRecordingActs();
  const now = useNow(running.length > 0);
  return running.map(({ recording, name, stop }) => (
    <Fragment key={recording.id}>
      <MenuLabel title={name}>
        <Pulse style={[styles.runs, { backgroundColor: colors.destructive }]} />
        <Text size="xs" style={styles.time} tone="mutedForeground" weight="500">
          {formatDuration(now - recording.started_at_ms)}
        </Text>
      </MenuLabel>
      <MenuItem icon="square" title="Stop recording" onPress={stop} />
    </Fragment>
  ));
}

export function RecordingSettingsItems() {
  const [settings, onChange] = useRecordingSettings();
  return (
    <>
      <MenuLabel title="New recording" />
      <MenuCheckboxItem
        isChecked={settings.follow}
        title="Follow automation"
        onChange={(follow) => onChange({ ...settings, follow })}
      />
      <MenuLabel title="When a recording stops" />
      <EditSettingsItems
        settings={settings}
        onChange={(edit) => onChange({ ...settings, ...edit })}
      />
    </>
  );
}

const CAPTURE_CHOICES = CAPTURES.map(({ value, label, title = label, detail }) => ({
  value,
  title,
  detail,
}));

const RATE_CHOICES = EDIT_RATES.map((fps) => ({ value: fps, title: `${fps} fps` }));

export function EditSettingsItems({
  settings,
  onChange,
}: {
  readonly settings: EditSettings;
  readonly onChange: (settings: EditSettings) => void;
}) {
  const inBursts = settings.capture === "bursts";
  const idles = IDLES.map(({ value, label, detail }) => ({
    value,
    title: label,
    detail,
    isOff: inBursts,
  }));
  return (
    <>
      <MenuSub title="Capture" value={choiceLabel(CAPTURES, settings.capture)} width={256}>
        <MenuRadioGroup
          choices={CAPTURE_CHOICES}
          label="Capture"
          value={settings.capture}
          onChoose={(capture) => onChange({ ...settings, capture })}
        />
      </MenuSub>
      <MenuSub
        title="Quiet stretches"
        value={inBursts ? "Continuous only" : choiceLabel(IDLES, settings.idle)}
        width={256}
      >
        <MenuRadioGroup
          choices={idles}
          label="Quiet stretches"
          value={settings.idle}
          onChoose={(idle) => onChange({ ...settings, idle })}
        />
      </MenuSub>
      <MenuSub title="Frame rate" value={`${settings.fps} fps`} width={176}>
        <MenuRadioGroup
          choices={RATE_CHOICES}
          label="Frame rate"
          value={settings.fps}
          onChoose={(fps) => onChange({ ...settings, fps })}
        />
      </MenuSub>
      <MenuCheckboxItem
        isChecked={settings.ripple}
        title="Highlight clicks"
        onChange={(ripple) => onChange({ ...settings, ripple })}
      />
    </>
  );
}

const PACE_CHOICES: readonly MenuChoice<Pace>[] = PACES.map(({ pace, label, detail }) => ({
  value: pace,
  title: label,
  detail,
}));

export function AutomationPaceItem() {
  const { features } = useWorkbench();
  const { pace, features: access } = useSessionSnapshot();
  const setPace = useSetPace();
  return features.recordings ? (
    <MenuSub
      icon="gauge"
      isOff={!access.recordings.write}
      title="Automation pace"
      value={PACES.find((one) => one.pace === pace)?.label}
      width={256}
    >
      <MenuRadioGroup
        choices={PACE_CHOICES}
        label="Automation pace"
        value={pace}
        onChoose={setPace}
      />
    </MenuSub>
  ) : null;
}

const styles = StyleSheet.create({
  runs: { borderRadius: 4, height: 8, width: 8 },
  time: { fontVariant: ["tabular-nums"] },
});
