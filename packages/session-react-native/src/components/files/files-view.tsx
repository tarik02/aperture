import {
  type FileKey,
  useFileAnswer,
  type FileChoice,
  useFileChoice,
  useFileRemoval,
} from "@aperture-browser/workbench-core";
import { Fragment, type ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useFileDrop } from "../../file-drop.ts";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Button } from "../../ui/button.tsx";
import { Checkbox } from "../../ui/checkbox.tsx";
import { SheetFoot, SheetScroll } from "../../ui/sheet.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import type { Files } from "../../workbench/files.ts";
import { ChosenFiles } from "./chosen-files.tsx";
import { DownloadRow, UploadRow } from "./file-row.tsx";
import { FileRequestBar } from "./file-request.tsx";
import { UploadProgressRow } from "./upload-progress.tsx";

export interface FilesViewProps {
  readonly files: Files;
  readonly isSheet?: boolean | undefined;
}

/** What was put into the session for its browser to take, and what that downloaded. */
export function FilesView({ files, isSheet = false }: FilesViewProps) {
  const { uploads, downloads, request, arrived, pick } = files;
  const { colors, radii } = useTheme();
  const { edges } = useSurface();
  const { features } = useWorkbench();
  const answer = useFileAnswer(files);
  const choice = useFileChoice(files, false);
  const removal = useFileRemoval(files, choice);
  const { isOver, handlers } = useFileDrop({
    isOn: features.uploads && features.access.uploads.write,
    onDrop: (_at, dropped) => files.put(dropped),
  });
  const Scroll = isSheet ? SheetScroll : ScrollView;
  const Foot = isSheet ? SheetFoot : Fragment;
  const isChoosing = choice.chosen.length > 0;
  const below = isSheet ? edges.bottom : 0;

  return (
    <View style={isSheet ? styles.filling : styles.fitting} {...handlers}>
      {request === undefined || answer === undefined ? null : (
        <FileRequestBar answer={answer} pick={pick} request={request} />
      )}
      <Scroll
        contentContainerStyle={{ paddingBottom: isChoosing ? 0 : below }}
        style={isSheet ? styles.filling : styles.fitting}
      >
        {features.uploads ? (
          <View style={styles.section}>
            <Head all={choice.uploads} choice={choice} title="Uploads">
              {request === undefined && pick !== undefined ? (
                <Button
                  icon="arrowUpFromLine"
                  size="xs"
                  title="Upload"
                  variant="outline"
                  onPress={pick.act}
                />
              ) : null}
            </Head>
            {uploads.inProgress.map((file) => (
              <UploadProgressRow key={file.name} file={file} onCancel={uploads.cancel} />
            ))}
            {uploads.uploads.map((file) => (
              <UploadRow
                key={file.name}
                answer={answer}
                choice={choice}
                file={file}
                isNew={arrived.includes(file.name)}
                removal={removal}
              />
            ))}
            {uploads.uploads.length === 0 && uploads.inProgress.length === 0 ? (
              <View
                style={[styles.nothing, { borderColor: colors.border, borderRadius: radii.md }]}
              >
                <Text size="xs" tone="mutedForeground">
                  Nothing uploaded
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
        {features.downloads ? (
          <View
            style={[
              styles.section,
              features.uploads ? { borderTopColor: colors.border, borderTopWidth: 1 } : undefined,
            ]}
          >
            <Head all={choice.downloads} choice={choice} title="Downloads" />
            {downloads.map((download) => (
              <DownloadRow
                key={download.id}
                choice={choice}
                download={download}
                removal={removal}
              />
            ))}
            {downloads.length === 0 ? (
              <Text size="xs" style={styles.none} tone="mutedForeground">
                No downloads
              </Text>
            ) : null}
          </View>
        ) : null}
      </Scroll>
      {isChoosing ? (
        <Foot>
          <ChosenFiles below={below} choice={choice} removal={removal} />
        </Foot>
      ) : null}
      {isOver ? (
        <View
          style={[
            styles.over,
            {
              backgroundColor: fade(colors.background, 0.9),
              borderColor: fade(colors.primary, 0.6),
              borderRadius: radii.md,
            },
          ]}
        >
          <Text weight="500">Drop to upload</Text>
        </View>
      ) : null}
    </View>
  );
}

function Head({
  title,
  all,
  choice,
  children,
}: {
  readonly title: string;
  readonly all: readonly FileKey[];
  readonly choice: FileChoice;
  readonly children?: ReactNode;
}) {
  const count = all.filter((key) => choice.chosen.includes(key)).length;
  return (
    <View style={styles.head}>
      {all.length === 0 ? null : (
        <Checkbox
          isChecked={count === all.length || (count > 0 && "mixed")}
          label={`Select all ${title.toLowerCase()}`}
          onChange={(isChosen) => choice.set(all, isChosen)}
        />
      )}
      <Text size="xs" style={styles.title} tone="mutedForeground" weight="500">
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  filling: { flex: 1 },
  fitting: { flexGrow: 0, flexShrink: 1 },
  section: { gap: 4, padding: 10 },
  head: { alignItems: "center", flexDirection: "row", gap: 8, height: 24, paddingHorizontal: 6 },
  title: { flex: 1 },
  nothing: {
    alignItems: "center",
    borderStyle: "dashed",
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 12,
  },
  none: { paddingHorizontal: 6, paddingVertical: 4 },
  over: {
    alignItems: "center",
    borderStyle: "dashed",
    borderWidth: 2,
    bottom: 4,
    justifyContent: "center",
    left: 4,
    position: "absolute",
    right: 4,
    top: 4,
  },
});
