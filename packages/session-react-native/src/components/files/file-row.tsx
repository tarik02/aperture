import type { Download, Uploaded } from "@aperture-browser/session-client";
import {
  downloadKey,
  downloadShown,
  type FileAnswer,
  type FileChoice,
  type FileKey,
  fileNameOf,
  type FileRemoval,
  formatBytes,
  uploadKey,
} from "@aperture-browser/workbench-core";
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useOver } from "../../over.ts";
import { TOUCHED } from "../../platform.ts";
import { type Color, fade } from "../../theme/color.ts";
import { SIZES } from "../../theme/sizes.ts";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../../ui/button.tsx";
import { Checkbox } from "../../ui/checkbox.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Press } from "../../ui/press.tsx";
import { Spinner } from "../../ui/spinner.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { type Saving, useSaving } from "../../workbench/files.ts";

/** Something came that was not there before. */
export const ARRIVED: Color = "#00bc7d";

export interface RowActs {
  readonly choice: FileChoice;
  readonly removal: FileRemoval;
}

export function UploadRow({
  file: { name, size },
  isNew,
  answer,
  choice,
  removal,
}: RowActs & {
  readonly file: Uploaded;
  readonly isNew: boolean;
  readonly answer: FileAnswer | undefined;
}) {
  const { colors } = useTheme();
  const { access } = useWorkbench().features;
  const key = uploadKey(name);
  const saving = useSaving(key);
  const isGiven = answer?.chosen.includes(name) === true;
  const isChosen = choice.chosen.includes(key);
  const color = isGiven
    ? colors.accent
    : isChosen
      ? fade(colors.primary, 0.08)
      : isNew
        ? fade(ARRIVED, 0.12)
        : undefined;
  const row = (isOver: boolean) => (
    <>
      {choice.uploads.includes(key) ? (
        <RowCheckbox choice={choice} fileKey={key} />
      ) : (
        <Icon
          name={isGiven ? "check" : "file"}
          color={isGiven ? undefined : colors.mutedForeground}
        />
      )}
      <Text lines={1} style={styles.name}>
        {name}
      </Text>
      <Fact isSaving={saving?.isSaving}>{formatBytes(size)}</Fact>
      <RowButtons
        fileKey={key}
        isOver={isOver}
        removal={removal}
        removes={access.uploads.write}
        saving={saving}
        isAway={choice.chosen.length > 0}
      />
    </>
  );
  return answer === undefined ? (
    <Row color={color}>{row}</Row>
  ) : (
    <Press
      fill={{ rest: color, lit: isGiven ? colors.accent : colors.muted, radius: ROUND }}
      label={name}
      role="checkbox"
      state={{ checked: isGiven }}
      style={() => styles.row}
      onPress={() => answer.toggle(name)}
    >
      {({ isHovered }) => row(isHovered)}
    </Press>
  );
}

export function DownloadRow({
  download,
  choice,
  removal,
}: RowActs & { readonly download: Download }) {
  const { colors } = useTheme();
  const { access } = useWorkbench().features;
  const { name, state } = download;
  const key = downloadKey(name);
  const saving = useSaving(key);
  const isDone = state === "done";
  return (
    <Row color={choice.chosen.includes(key) ? fade(colors.primary, 0.08) : undefined}>
      {(isOver) => (
        <>
          {choice.downloads.includes(key) && isDone ? (
            <RowCheckbox choice={choice} fileKey={key} />
          ) : (
            <DownloadMark state={state} />
          )}
          {isDone && saving !== undefined ? (
            <Press label={`Download ${name}`} style={() => styles.name} onPress={saving.act}>
              <Text
                lines={1}
                style={[styles.link, { textDecorationColor: fade(colors.mutedForeground, 0.5) }]}
              >
                {name}
              </Text>
            </Press>
          ) : (
            <Text lines={1} style={styles.name}>
              {name}
            </Text>
          )}
          <Fact isFailed={state === "failed"} isSaving={saving?.isSaving}>
            {downloadShown(download)}
          </Fact>
          {isDone && access.downloads.write ? (
            <RowButtons
              removes
              fileKey={key}
              isAway={choice.chosen.length > 0}
              isOver={isOver}
              removal={removal}
            />
          ) : null}
        </>
      )}
    </Row>
  );
}

function DownloadMark({ state }: Pick<Download, "state">) {
  const { colors } = useTheme();
  switch (state) {
    case "done": {
      return <Icon name="arrowDownToLine" color={colors.mutedForeground} />;
    }
    case "failed": {
      return <Icon name="circleAlert" color={colors.destructive} />;
    }
    default: {
      return <Spinner color={colors.mutedForeground} />;
    }
  }
}

function Row({
  color,
  children,
}: {
  readonly color: Color | undefined;
  readonly children: (isOver: boolean) => ReactNode;
}) {
  const [isOver, setOver] = useState(false);
  const over = useOver(setOver);
  return (
    <View
      style={[styles.row, { backgroundColor: color }]}
      onPointerEnter={over.enter}
      onPointerLeave={over.leave}
    >
      {children(isOver)}
    </View>
  );
}

function RowCheckbox({
  fileKey,
  choice,
}: {
  readonly fileKey: FileKey;
  readonly choice: FileChoice;
}) {
  return (
    <Checkbox
      isChecked={choice.chosen.includes(fileKey)}
      label={`Select ${fileNameOf(fileKey)}`}
      onChange={(isChosen, isRange) => choice.mark(fileKey, isChosen, isRange)}
    />
  );
}

function Fact({
  isFailed = false,
  isSaving = false,
  children,
}: {
  readonly isFailed?: boolean | undefined;
  readonly isSaving?: boolean | undefined;
  readonly children: string;
}) {
  const { colors } = useTheme();
  return isSaving ? (
    <Spinner color={colors.mutedForeground} size={12} />
  ) : (
    <Text size="xs" style={styles.fact} tone={isFailed ? "destructive" : "mutedForeground"}>
      {children}
    </Text>
  );
}

function RowButtons({
  fileKey,
  removes,
  removal,
  saving,
  isOver,
  isAway = false,
}: {
  readonly fileKey: FileKey;
  readonly removes: boolean;
  readonly removal: FileRemoval;
  readonly saving?: Saving | undefined;
  readonly isOver: boolean;
  /** While files are chosen the buttons are for these: their room stays. */
  readonly isAway?: boolean | undefined;
}) {
  const { colors } = useTheme();
  const name = fileNameOf(fileKey);
  const color = isOver || TOUCHED ? colors.foreground : fade(colors.foreground, 0.55);
  if (isAway) {
    return (
      <>
        {saving === undefined ? null : <View style={styles.button} />}
        <View style={styles.button} />
      </>
    );
  }
  if (removal.asked === fileKey) {
    return (
      <>
        <RowButton icon="close" label={`Keep ${name}`} onPress={() => removal.ask(undefined)} />
        <RowButton
          color={colors.destructive}
          icon="check"
          label={`Confirm removing ${name}`}
          onPress={removes ? () => removal.remove(fileKey) : undefined}
        />
      </>
    );
  }
  return (
    <>
      {saving === undefined ? null : (
        <RowButton
          color={color}
          icon="arrowDownToLine"
          label={`Download ${name}`}
          onPress={saving.act}
        />
      )}
      <RowButton
        color={color}
        icon="trash"
        label={`Remove ${name}`}
        onPress={removes ? () => removal.ask(fileKey) : undefined}
      />
    </>
  );
}

export function RowButton(
  props: Pick<Parameters<typeof IconButton>[0], "icon" | "label" | "color" | "onPress">,
) {
  return <IconButton {...props} hidesLabel iconSize={12} size={SIZES.small} />;
}

const ROUND = 6;

export const styles = StyleSheet.create({
  row: {
    borderRadius: ROUND,
    gap: 8,
    alignItems: "center",
    flexDirection: "row",
    minHeight: 28,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  name: { flex: 1 },
  link: { flexShrink: 1, textDecorationLine: "underline" },
  fact: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  button: { height: SIZES.small, width: SIZES.small },
});
